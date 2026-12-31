import Foundation
import LinkReal
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import LinkCore
@testable import XinuLink

@Suite("link.phone")
struct TransportTests {
  private let net = MemoryNet()
  private let phone = LinkKeys.newSecret()

  private func host(_ clock: any Clock<Duration> = ContinuousClock()) async throws -> Host {
    let host = try await Host(on: net, clock: clock)
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    return host
  }

  @Test("link.files: whole each way over a socket of this Mac", arguments: [25, 50])
  func files(megabytes: Int) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let relay = LinkRelay(kind: .free, url: "loopback:\(freePort())")
    let host = try await Host(on: LoopbackCarrier(), relay: relay)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    let way = host.phone(phone)
    let file = Server.bytes(megabytes * 1024 * 1024)
    let digest = sha256Hex(file)
    // From the disk to the disk, as the app does it.
    let source = folder.appending(path: "source")
    try file.write(to: source)
    let sum = try await way.send(
      WireRequest(
        method: "POST", path: "/sum", headers: [:], body: .file(source, size: file.count)))
    #expect(String(decoding: sum.body, as: UTF8.self) == digest)
    let copy = try BodyFile(folder.appending(path: "copy"))
    let back = try await way.fetch(request("GET", "/bytes/\(file.count)"), to: copy)
    #expect(back.status == 200 && back.body.isEmpty)
    #expect(try copy.finish() == digest)
    #expect(try Data(contentsOf: copy.url) == file)
    // The words of a refusal are not taken for the file.
    let none = try BodyFile(folder.appending(path: "none"))
    let refused = try await way.fetch(request("GET", "/refuse"), to: none)
    #expect(refused.status == 413 && refused.body == Data("no".utf8))
    #expect(try Data(contentsOf: none.url).isEmpty)
  }

  @Test("link.offered: a Mac that shows its code asks over the connection of whoever called it")
  func offered() async throws {
    let secret = LinkKeys.newSecret()
    let place = try await CalledPlace(
      secret: secret, carrier: net, relays: [Host.relay.url], clock: FastClock())
    let relays = [OfferedRelay(kind: .free, url: Host.relay.url)]
    #expect(place.link == OfferedLink(id: key(secret), relays: relays))
    // Somebody who calls and says nothing takes the turn of nobody else.
    let stranger = LinkKeys.newSecret()
    net.change { $0.silentCallers = [key(stranger)] }
    let silent = try await net.endpoint(secret: stranger, relay: Host.relay, accepts: false)
    let calling = Task { _ = try? await silent.dial(key(secret)) }
    try await eventually("the stranger has called") { net.dials.count == 1 }

    let caller = try await net.endpoint(secret: phone, relay: Host.relay, accepts: false)
    let serving = Task {
      let connection = try await caller.dial(key(secret))
      let stream = try #require(await connection.next())
      var got = Data()
      while got.range(of: Data("\r\n\r\n".utf8)) == nil { got += try await stream.read() }
      try await stream.write(Data("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".utf8))
      // Whoever has the whole answer may hang up first, and then there is nobody to say the end to.
      try? await stream.finish()
      let line = String(decoding: got, as: UTF8.self).components(separatedBy: "\r\n")[0]
      return (line, await connection.ended())
    }
    let way = try #require(await place.next())
    let answer = try await way.send(request("GET", "/v1/pair/status"))
    #expect(answer.status == 200 && answer.body == Data("ok".utf8))
    await #expect(throws: TransportError.hostSilent) {
      _ = try await way.open(request("GET", "/v1/stream"))
    }
    way.close()
    let (line, end) = try await serving.value
    #expect(line == "GET /v1/pair/status HTTP/1.1" && end == .done)
    place.close()
    #expect(await place.next() == nil)
    await calling.value
    for one in [silent, caller] { one.close() }
  }

  @Test("link.parts: a part goes from its place in the file, and says how far it is")
  func parts() async throws {
    let host = try await host()
    defer { host.end() }
    let file = Server.bytes(300_000)
    let source = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: source) }
    try file.write(to: source)
    let way = host.phone(phone)
    for range in [0..<100_000, 100_000..<300_000, 299_999..<300_000] {
      let told = Mutex<[Int]>([])
      var part = WireRequest(
        method: "POST", path: "/sum", headers: [:], body: .slice(source, range))
      part.sent = { count in told.withLock { $0.append(count) } }
      let sum = try await way.send(part)
      #expect(String(decoding: sum.body, as: UTF8.self) == sha256Hex(file[range]))
      // The answer can be here before the last word about the way there.
      try await eventually("it said so") { told.withLock { $0.last } == range.count }
      #expect(told.withLock { $0 == $0.sorted() })
    }
    // What lies behind the end is no part.
    let clock = FastClock()
    await #expect(throws: TransportError.hostSilent) {
      try await host.phone(phone, clock: clock).send(
        WireRequest(
          method: "POST", path: "/sum", headers: [:], body: .slice(source, 299_000..<301_000)))
    }
  }

  @Test("link.parts: a file of a message goes from the disk, and its share grows on the way")
  func share() async throws {
    let host = try await host()
    defer { host.end() }
    let file = Server.bytes(8 * LinkLimits.piece)
    let source = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: source) }
    try file.write(to: source)
    let range = LinkLimits.piece..<file.count
    let told = Mutex<[Double]>([])
    let (sum, _) = try await host.phone(phone).upload(
      request("POST", "/sum"), .slice(source, range), name: "part", nonce: "n"
    ) { share in told.withLock { $0.append(share) } }
    #expect(String(decoding: sum.body, as: UTF8.self) == sha256Hex(file[range]))
    #expect(told.withLock { Set($0.filter { $0 > 0 && $0 < 1 }).count } > 3)
    #expect(told.withLock { $0.max() } == 1)
  }

  @Test("link.parts: more parts than the host has streams leave room for everything else")
  func manyParts() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    let part = Server.bytes(2 * LinkLimits.piece)
    let digest = sha256Hex(part)
    net.change { $0.delay = .milliseconds(5) }
    let count = LinkLimits.streams + 36
    let good = try await withThrowingTaskGroup(of: Bool.self) { group in
      for _ in 0..<count {
        group.addTask {
          let sum = try await way.send(request("POST", "/sum", part))
          return String(decoding: sum.body, as: UTF8.self) == digest
        }
      }
      return try await group.reduce(into: 0) { $0 += $1 ? 1 : 0 }
    }
    #expect(good == count)
    // The next one may be there before the server has counted the end of the last.
    #expect(host.gateway.seen.atOnce < LinkLimits.streams / 2)
  }

  @Test("link.parts: whoever leaves while it waits for its turn is gone at once and holds no place")
  func leftInTheLine() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    let part = Server.bytes(2 * LinkLimits.piece)
    let send: @Sendable (String) -> Task<WireAnswer, any Error> = { path in
      Task { try await way.send(request("POST", path, part)) }
    }
    let busy = (0..<LinkTransport.uploads).map { _ in send("/never") }
    try await eventually("every place is taken") {
      host.gateway.seen.requests.count == LinkTransport.uploads
    }
    let waiting = send("/sum")
    try await eventually("it stands in the line") { way.inLine == 1 }
    let start = ContinuousClock.now
    waiting.cancel()
    await #expect(throws: CancellationError.self) { try await waiting.value }
    #expect(start.duration(to: .now) < .seconds(1))
    #expect(way.inLine == 0)
    // Its place in the line has gone with it, so the next one gets the first place that is free.
    let next = send("/sum")
    try await eventually("the next one stands there") { way.inLine == 1 }
    busy[0].cancel()
    #expect(try await next.value.status == 200)

    let last = send("/never")
    try await eventually("it has the last place") {
      host.gateway.seen.requests.count { $0 == "POST /never" } == LinkTransport.uploads + 1
    }
    let late = (0..<4).map { _ in send("/sum") }
    try await eventually("all of them wait") { way.inLine == late.count }
    way.close()
    for one in busy + [last] + late {
      await #expect(throws: (any Error).self) { try await one.value }
    }
    #expect(net.dials.count == 1, "a line that was closed dials nobody")
  }

  @Test("a file that became shorter on the way is no file")
  func shortFile() async throws {
    let host = try await host()
    defer { host.end() }
    let source = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: source) }
    try Data(count: 1000).write(to: source)
    let way = host.phone(phone, clock: FastClock(whole: FastClock.answers))
    await #expect(throws: TransportError.hostSilent) {
      try await way.send(
        WireRequest(method: "POST", path: "/sum", headers: [:], body: .file(source, size: 2000)))
    }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
  }

  @Test("link.files: a slow line that moves is not given up, in either direction")
  func slow() async throws {
    let host = try await host()
    defer { host.end() }
    // Each direction takes longer than the patience, which is two seconds of this clock.
    net.change { $0.delay = .milliseconds(45) }
    let way = host.phone(phone, clock: FastClock(factor: 10))
    let file = Server.bytes(64 * LinkLimits.piece)
    async let up = way.send(request("POST", "/sum", file))
    // The host reads its socket in smaller pieces, so the way back needs fewer bytes for the same time.
    let small = file.count / 8
    async let down = way.send(request("GET", "/bytes/\(small)"))
    #expect(try await String(decoding: up.body, as: UTF8.self) == sha256Hex(file))
    #expect(try await down.body == file.prefix(small))
    // So slow a line is asked whether it lives, and another may be dialled beside it (R-355). Nothing is sent twice.
    let sent = host.gateway.seen.requests.filter { !$0.hasSuffix("/v1/hello") }
    #expect(sent.sorted() == ["GET /bytes/\(small)", "POST /sum"])
  }

  @Test("over a socket of this Mac no first request is cut by the end of the handshake")
  func firstRequests() async throws {
    let relay = LinkRelay(kind: .free, url: "loopback:\(freePort())")
    let host = try await Host(on: LoopbackCarrier(), relay: relay)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    for _ in 0..<25 {
      let ways = (0..<8).map { _ in host.phone(phone) }
      let answers = try await withThrowingTaskGroup(of: Int.self) { group in
        for way in ways {
          group.addTask { try await way.send(request("GET", "/bytes/1")).status }
        }
        var all: [Int] = []
        for try await one in group { all.append(one) }
        return all
      }
      #expect(answers == Array(repeating: 200, count: 8))
      for way in ways { way.close() }
      try await eventually("they are gone") { host.forwarder.counts.open == 0 }
    }
  }

  @Test("answers in pieces, refusals before the end of a body, and answers that were cut")
  func answers() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    let chunks = try await way.send(request("GET", "/chunks"))
    #expect(chunks.body == Data("hello world".utf8))
    let refused = try await way.send(request("POST", "/refuse", Server.bytes(3_000_000)))
    #expect(refused.status == 413)
    // Never a part of an answer as if it were the whole.
    await #expect(throws: TransportError.hostSilent) { try await way.send(request("GET", "/half")) }
    #expect(try await way.send(request("GET", "/bytes/0")).body.isEmpty)
    #expect(net.open == 1, "all of them went over one connection")
  }

  @Test("what comes without a tap stays small: of a larger answer only the head is loaded")
  func unasked() async throws {
    let host = try await host()
    defer { host.end() }
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let way = host.phone(phone, network: Network(isCostly: true))
    #expect(way.isCostly && !host.phone(phone).isCostly)
    func load(_ path: String, atMost limit: Int) async throws -> Data {
      let file = try BodyFile(folder.appending(path: UUID().uuidString))
      var request = request("GET", path)
      request.largestAnswer = limit
      _ = try await way.fetch(request, to: file)
      return try Data(contentsOf: file.url)
    }
    await #expect(throws: AnswerTooLarge(size: 60_000_000)) {
      try await load("/large", atMost: 5_000_000)
    }
    #expect(try await load("/bytes/5000", atMost: 5000) == Server.bytes(5000))
    // Without its size in the head it ends with the piece that is too much.
    await #expect(throws: AnswerTooLarge(size: 11)) { try await load("/chunks", atMost: 10) }
    #expect(try await load("/chunks", atMost: 11) == Data("hello world".utf8))
    #expect(net.open == 1, "the connection stays")
  }

  @Test("a WebSocket is one stream, with frames of every size")
  func webSocket() async throws {
    let host = try await host()
    defer { host.end() }
    let socket = try await host.phone(phone).open(request("GET", "/stream"))
    #expect(socket.header("X-Mark") == "yes")
    for count in [0, 1, 125, 126, 65_535, 65_536, 300_000] {
      let text = String(repeating: "x", count: count)
      try await socket.send(text)
      #expect(try await socket.receive() == text)
    }
    try await socket.send("pongs")
    #expect(try await socket.receive() == "7")
    try await socket.send("bye")
    await #expect(throws: TransportError.closed(4401)) { try await socket.receive() }
  }

  /// Without the guard the first write ends the program that runs the tests.
  @Test("a caller that hung up before it was taken is an error of the write and nothing more")
  func goneBefore() async throws {
    var ends: [Int32] = [0, 0]
    try #require(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    close(ends[1])
    let stream = SocketStream(ends[0])
    await #expect(throws: LinkError.cut) { try await stream.write(Data("late".utf8)) }
    stream.abort(.cut)
  }

  @Test("whoever waits on a socket is told when it is closed")
  func closing() async throws {
    let host = try await host()
    defer { host.end() }
    let socket = try await host.phone(phone).open(request("GET", "/stream"))
    let waiting = Task { try await socket.receive() }
    try await Task.sleep(for: .milliseconds(20))
    socket.close()
    await #expect(throws: TransportError.hostSilent) { try await waiting.value }
  }

  @Test("link.states: the way is what the connection says")
  func states() async throws {
    let host = try await host()
    defer { host.end() }
    let network = Network()
    let way = host.phone(phone, network: network)
    #expect(way.state == .none(.unreachable))
    _ = try await way.send(request("GET", "/bytes/1"))
    #expect(way.state == .free)
    net.change { $0.isDirect = true }
    try await eventually("direct") { way.state == .direct }
    net.change { $0.isDirect = false }
    try await eventually("through the relay") { way.state == .free }
    net.cut()
    try await eventually("none") { way.state == .none(.unreachable) }
    network.change(to: .noInternet)
    #expect(way.state == .none(.offline))
    await #expect(throws: TransportError.noInternet) { try await way.send(request("GET", "/a")) }
    network.change(to: .signInPage)
    #expect(way.state == .none(.signInPage))
    await #expect(throws: TransportError.signInPage) { try await way.send(request("GET", "/a")) }
    #expect(net.dials.count == 1, "without a network nobody is dialled")
    network.change()
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dials.count == 2)
  }

  @Test("link.states: nothing answers, or a relay answers and the host is not there")
  func noWay() async throws {
    let clock = FastClock()
    let place = LinkPlace(id: key(LinkKeys.newSecret()), relays: [Host.relay])
    let way = LinkTransport(
      to: place, secret: phone, carrier: net, network: Network(), clock: clock)
    let start = ContinuousClock.now
    await #expect(throws: TransportError.hostSilent) { try await way.send(request("GET", "/a")) }
    net.change { $0.deadRelays = [Host.relay.url] }
    await #expect(throws: TransportError.unreachable) { try await way.send(request("GET", "/a")) }
    // The library itself would say so after 30 seconds, and takes no notice of a cancellation.
    #expect(start.duration(to: .now) < .seconds(5))
  }

  @Test("link.states: two relays are dialled side by side, and one that is dead costs no time")
  func twoRelays() async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.deadRelays = ["own"] }
    let place = LinkPlace(
      id: host.place.id, relays: [LinkRelay(kind: .own, url: "own"), Host.relay])
    let way = LinkTransport(to: place, secret: phone, carrier: net, network: Network())
    let start = ContinuousClock.now
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(start.duration(to: .now) < .seconds(3))
    #expect(way.state == .free)
  }

  @Test("link.opening: a connection that lives is kept, and a dead one is given up after a second")
  func woke() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    _ = try await way.send(request("GET", "/bytes/1"))
    way.woke()
    _ = try await way.send(request("GET", "/bytes/1"))
    #expect(net.dials.count == 1, "it answered, so it is used again")
    #expect(host.gateway.seen.requests.contains("POST /v1/hello"))

    // The system ended it while the app slept, and no word of that arrives.
    net.deaden()
    let start = ContinuousClock.now
    way.woke()
    let answer = Task { try await way.send(request("GET", "/bytes/1")) }
    try await Task.sleep(for: .milliseconds(300))
    #expect(net.dials.count == 1, "it has a second")
    #expect(try await answer.value.status == 200)
    #expect(net.dials.count == 2)
    #expect(start.duration(to: .now) >= .milliseconds(990))
    try await eventually("the dead one is let go") { net.open == 1 }
  }

  /// Rule 30 of L35: the looks are for somebody who sits before the app.
  @Test("link.opening: a line that rests is asked nothing, and is used again as it is")
  func rests() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone, clock: FastClock(whole: FastClock.answers))
    _ = try await way.send(request("GET", "/bytes/1"))
    let asked = { host.gateway.seen.requests.count { $0 == "POST /v1/hello" } }
    way.woke()
    try await eventually("it is asked again and again") { asked() >= 3 }
    way.rested()
    // One question may be under way.
    try await Task.sleep(for: .milliseconds(200))
    let before = asked()
    try await Task.sleep(for: .seconds(1))
    #expect(asked() == before, "four looks would have come")
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
  }

  @Test("link.opening: a line that only answers late is left without a loss of what is under way")
  func late() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone, clock: FastClock(factor: 4, whole: FastClock.requests))
    _ = try await way.send(request("GET", "/bytes/1"))
    // There and back takes more than the second that it has, and less than three. It is three or four pieces.
    net.change { $0.delay = LinkLine.question / 4 / 2 }
    let file = Server.bytes(24 * LinkLimits.piece)
    let upload = Task { try await way.send(request("POST", "/sum", file)) }
    try await eventually("it is under way") {
      host.gateway.seen.requests.contains("POST /sum")
    }
    // One question, at the opening. Each later look would ask so slow a line again, and dial again beside it.
    way.woke()
    way.rested()
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dials.count == 2)
    #expect(try await String(decoding: upload.value.body, as: UTF8.self) == sha256Hex(file))
    try await eventually("then the old one ends") { net.open == 1 }
    #expect(way.state == .free)
  }

  @Test("where nobody else answers, the old connection is kept for as long as it is there")
  func onlyOne() async throws {
    let host = try await host()
    defer { host.end() }
    // That nobody else answers is known when the limit of a call has passed.
    let whole = FastClock.answers.subtracting([LinkLimits.dial])
    let way = host.phone(phone, clock: FastClock(factor: 5, whole: whole))
    _ = try await way.send(request("GET", "/bytes/1"))
    net.change { $0.stalls = true }
    way.woke()
    await #expect(throws: (any Error).self) { try await way.send(request("GET", "/bytes/1")) }
    #expect(net.open == 1 && way.state == .free)
    net.change { $0.stalls = false }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.open == 1)
  }

  @Test("link.opening: another network makes the old connection show that it lives")
  func anotherNetwork() async throws {
    let host = try await host()
    defer { host.end() }
    let network = Network()
    let way = host.phone(phone, network: network)
    var changes = way.pathChanges.makeAsyncIterator()
    _ = try await way.send(request("GET", "/bytes/1"))
    network.change()
    #expect(await changes.next() == .open)
    _ = try await way.send(request("GET", "/bytes/1"))
    #expect(host.gateway.seen.requests.filter { $0 == "POST /v1/hello" }.count == 1)
  }

  @Test("a connection that ended between two requests is made anew without a word to anybody")
  func again() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    for _ in 0..<20 {
      #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
      net.cut()
    }
    #expect(net.dials.count == 20)
  }

  @Test("a request whose caller left ends at once, also where nothing moves")
  func cancelled() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone)
    _ = try await way.send(request("GET", "/bytes/1"))
    for path in ["/never", "/bytes/1"] {
      if path != "/never" { net.change { $0.stalls = true } }
      let call = Task { try await way.send(request("GET", path)) }
      try await Task.sleep(for: .milliseconds(30))
      let start = ContinuousClock.now
      call.cancel()
      await #expect(throws: CancellationError.self) { try await call.value }
      #expect(start.duration(to: .now) < .seconds(1))
    }
  }

  @Test("a request that hears nothing for its time ends alone")
  func silence() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone, clock: FastClock(whole: FastClock.answers))
    await #expect(throws: TransportError.hostSilent) {
      try await way.send(request("GET", "/never"))
    }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dials.count == 1 && way.state == .free, "it answers others")
  }

  /// On a line of its own: after a silent request the transport still asks whether its connection lives, and one that
  /// dies meanwhile is replaced before anything goes over it.
  @Test("a dead connection ends with the request that hears nothing on it")
  func deadLine() async throws {
    let host = try await host()
    defer { host.end() }
    let way = host.phone(phone, clock: FastClock(whole: FastClock.answers))
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    net.deaden()
    await #expect(throws: TransportError.hostSilent) {
      try await way.send(request("POST", "/sum", Server.bytes(1_000_000)))
    }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dials.count == 2)
  }

  @Test("link.sick: an answer from before a silence does not prove the line that was silent since")
  func answeredBefore() async throws {
    let host = try await host()
    defer { host.end() }
    let (patience, question) = (Once<Bool>(), Once<Bool>())
    let clock = FastClock(
      whole: FastClock.answers,
      held: [
        LinkTransport.patience / 10: patience, LinkLine.question: question,
        LinkLine.silence: question,
      ])
    let way = host.phone(phone, clock: clock)
    defer { way.close() }
    let greetings = { host.gateway.seen.requests.count { $0 == "POST /v1/hello" } }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    host.gateway.greetings.withLock { $0 = 0 }
    defer { host.gateway.greetings.withLock { $0 = nil } }

    // The request waits, so the line is asked whether it lives. That answer is held until the request was given up.
    let silent = Task { try await way.send(request("GET", "/never")) }
    try await eventually("the line is asked") { greetings() == 1 }
    patience.set(true)
    await #expect(throws: TransportError.hostSilent) { try await silent.value }
    host.gateway.greetings.withLock { $0 = 1 }
    try await eventually("it is asked again") { greetings() == 2 }

    // Now it is dead, and what comes next goes over another one.
    net.deaden()
    host.gateway.greetings.withLock { $0 = nil }
    question.set(true)
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dials.count == 2)
  }

  @Test("link.busy: a daemon that is busy for a moment is greeted again on the new line")
  func busyForAMoment() async throws {
    let host = try await host()
    defer { host.end() }
    // The time that a new line has to prove itself does not pass here, so that the test may take its own.
    let clock = FastClock(whole: FastClock.answers, held: [LinkLine.silence: Once<Bool>()])
    let way = host.phone(phone, clock: clock)
    defer { way.close() }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    host.gateway.greetingLimited.withLock { $0 = true }
    net.cut()
    let answer = Task { try await way.send(request("GET", "/bytes/1")) }
    try await eventually("the new line was refused") { host.gateway.refused.withLock { $0 } > 0 }
    #expect(host.gateway.seen.requests.count { $0 == "GET /bytes/1" } == 1, "no proof yet")
    host.gateway.greetingLimited.withLock { $0 = false }
    #expect(try await answer.value.status == 200)
    #expect(net.dials.count == 2)
  }

  @Test("many requests at once share one connection")
  func many() async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.delay = .milliseconds(5) }
    let way = host.phone(phone)
    let all = await withTaskGroup(of: Int?.self) { group in
      for _ in 0..<150 {
        group.addTask { try? await way.send(request("GET", "/bytes/1000")).body.count }
      }
      return await group.reduce(into: []) { $0.append($1) }
    }
    #expect(all.allSatisfy { $0 == 1000 } && all.count == 150)
    #expect(net.dials.count == 1)
  }

  @Test("nothing of a request can become a second one")
  func heads() async throws {
    let host = try await host()
    defer { host.end() }
    let bad = WireRequest(
      method: "GET", path: "/bytes/1", headers: ["A": "b\r\nGET /other HTTP/1.1"], body: Data())
    await #expect(throws: (any Error).self) { try await host.phone(phone).send(bad) }
    #expect(host.gateway.seen.requests.isEmpty)
  }

  @Test("a build without the library refuses the link")
  func notBuilt() {
    if !RealCarrier.isBuilt { #expect(throws: LinkError.notBuilt) { try RealCarrier.make() } }
  }
}
