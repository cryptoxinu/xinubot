import Foundation
import LinkCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import LinkProgram

final class Reports: Sendable {
  private let all = Mutex<[LinkReport]>([])
  func add(_ report: LinkReport) { all.withLock { $0.append(report) } }
  var now: [LinkReport] { all.withLock { $0 } }
}

/// Ten seconds pass in a tenth of one.
struct HundredTimes: Clock {
  var now: ContinuousClock.Instant { .now }
  var minimumResolution: Duration { .nanoseconds(1) }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try await Task.sleep(for: ContinuousClock.now.duration(to: deadline) / 100)
  }
}

/// Notes for which relays an endpoint was asked for. Without one: on the network of this Mac.
final class Noted: LinkCarrier {
  let net: MemoryNet
  private let all = Mutex<[String]>([])
  var relays: Set<String> { Set(all.withLock { $0 }) }
  init(_ net: MemoryNet) { self.net = net }
  func endpoint(
    secret: Data, relay: LinkRelay?, accepts: Bool
  ) async throws -> any LinkEndpoint {
    all.withLock { $0.append(relay?.url ?? "here") }
    return try await net.endpoint(secret: secret, relay: relay, accepts: accepts)
  }
}

/// The program without its process.
struct Bench {
  let net = MemoryNet()
  let noted: Noted
  var folder = "/nowhere"
  let reports = Reports()
  let secret = LinkKeys.newSecret()
  let program: LinkProgram
  let relay = LinkRelay(kind: .free, url: "one")
  let ours = OurRelay()
  let time = Told(Date(timeIntervalSince1970: 1_798_000_000))

  init(freeRelays: [String] = [], clock: any Clock<Duration> = ContinuousClock()) {
    noted = Noted(net)
    program = LinkProgram(
      carrier: noted, freeRelays: freeRelays, teller: ours, clock: clock,
      now: { [time] in time.value }, report: { [reports] in reports.add($0) })
  }
  var id: LinkKey { LinkKeys.publicKey(of: secret)! }
  var start: LinkOrder.Start {
    .init(key: base64url(secret), gateway: "\(folder)/g", pairing: "\(folder)/p")
  }
  func give(_ order: LinkOrder) async throws -> Bool {
    await program.take(try JSONEncoder().encode(order))
  }
}

/// As a new Mac names it in its offer.
private func offered(_ relay: LinkRelay) -> OfferedRelay {
  OfferedRelay(kind: relay.kind == .own ? .own : .free, url: relay.url)
}

@Suite("link.orders") struct OrderTests {
  @Test("a build with the library starts in its sandbox alone, and one without it in no release")
  func whoMayStart() {
    func status(
      _ words: [String], built: Bool, confined: Bool = true, fixtures: Bool = false
    ) -> Int32? {
      LinkMain.exitBeforeStart(
        ["xinu-link"] + words, built: built, isConfined: confined, fixtures: fixtures)
    }
    #expect(status([], built: true) == nil)
    #expect(status([], built: true, confined: false) == LinkExit.blocked)
    #expect(status([], built: true, confined: false, fixtures: true) == LinkExit.blocked)
    #expect(status([], built: false) == LinkExit.notBuilt)
    #expect(status([], built: false, confined: false, fixtures: true) == nil)
    // Xinu Host asks this outside the sandbox.
    #expect(status([LinkExit.check], built: true, confined: false) == LinkExit.done)
    #expect(status([LinkExit.check], built: false, fixtures: true) == LinkExit.notBuilt)
    #expect(status(["--other"], built: true) == LinkExit.badOrder)
    // The tests run in no sandbox, so what a start asks says no here.
    #expect(!Confinement.holds)
  }

  @Test func readyIsSaidOnceWithTheListAndAPlace() async throws {
    let b = Bench()
    #expect(try await b.give(LinkOrder(start: b.start, relays: [b.relay])))
    try await eventually("it is on the relay") {
      b.reports.now.contains { $0.state?.free == true }
    }
    #expect(b.reports.now.allSatisfy { $0.ready == nil })
    #expect(try await b.give(LinkOrder(allow: LinkAdmitParams(devices: []))))
    #expect(b.reports.now.compactMap(\.ready) == [.init(id: b.id)])
    b.net.change { $0.deadRelays = ["one"] }
    try await eventually("the relay is gone") { b.reports.now.last?.state?.free == false }
    b.net.change { $0.deadRelays = [] }
    try await eventually("the relay is back") { b.reports.now.last?.state?.free == true }
    #expect(b.reports.now.compactMap(\.ready).count == 1)
    await b.program.end()
  }

  @Test func aRelayThatStaysCutsNobodyOff() async throws {
    let b = Bench()
    let phone = LinkKeys.newSecret()
    let list = LinkAdmitParams(devices: [LinkKeys.publicKey(of: phone)!])
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }
    let connection = try await b.net.endpoint(secret: phone, relay: b.relay, accepts: false)
      .dial(b.id)
    try await eventually("it is open") { b.reports.now.last?.state?.open == 1 }
    let own = LinkRelay(kind: .own, url: "two")
    #expect(try await b.give(LinkOrder(relays: [b.relay, own])))
    try await eventually("on both") { b.reports.now.contains { $0.state?.own == true } }
    #expect(b.net.open == 1)
    #expect(try await b.give(LinkOrder(relays: [own])))
    // The phone dials again, over the other relay. It is not told that it was struck off the list.
    let end = await connection.ended()
    #expect(end == .done || end == .lost)
    try await eventually("nobody is left on it") { b.net.open == 0 }
    await b.program.end()
  }

  @Test func theFirstFreeRelayThatAnswersIsChosenWithAKeyOfNobody() async throws {
    let b = Bench(freeRelays: ["dead", "alive"])
    b.net.change { $0.deadRelays = ["dead"] }
    #expect(try await b.give(LinkOrder(start: b.start, choose: true)))
    try await eventually("one was chosen") { b.reports.now.contains { $0.chosen != nil } }
    #expect(
      b.reports.now.compactMap(\.chosen) == [LinkRelay(kind: .free, url: "alive")])
    // Xinu Host could not write it down.
    #expect(try await b.give(LinkOrder(choose: true)))
    try await eventually("asked again") { b.reports.now.compactMap(\.chosen).count == 2 }
    await b.program.end()
  }

  @Test("link.silent: it says every ten seconds that it lives, and nothing else")
  func alive() async throws {
    let b = Bench(clock: HundredTimes())
    #expect(try await b.give(LinkOrder(start: b.start)))
    try await eventually("three times") {
      b.reports.now.filter { $0 == LinkReport(alive: true) }.count >= 3
    }
    await b.program.end()
    let count = b.reports.now.count
    try await Task.sleep(for: .milliseconds(300))
    #expect(b.reports.now.count <= count + 1)
  }

  @Test func aProbeSaysWhetherTheRelayLeadsHere() async throws {
    let b = Bench()
    let list = LinkAdmitParams(devices: [])
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }
    #expect(try await b.give(LinkOrder(probe: .init(n: 1, relay: b.relay))))
    b.net.change { $0.deadRelays = ["dead"] }
    let dead = LinkRelay(kind: .own, url: "dead")
    #expect(try await b.give(LinkOrder(probe: .init(n: 2, relay: dead))))
    try await eventually("both were answered") {
      b.reports.now.compactMap(\.probed).count == 2
    }
    #expect(
      Set(b.reports.now.compactMap(\.probed).map { "\($0.n) \($0.answers)" })
        == ["1 true", "2 false"])
    await b.program.end()
  }

  @Test("link.offered_mac: a new Mac is dialled by the host and reaches the pairing door alone")
  func offeredMac() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(
      path: "x\(UUID().uuidString.prefix(8))")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    var b = Bench()
    b.folder = folder.path(percentEncoded: false)
    let (gateway, pairing) = (try Door(b.start.gateway), try Door(b.start.pairing))
    defer {
      gateway.close()
      pairing.close()
    }
    let secret = LinkKeys.newSecret()
    let mac = LinkKeys.publicKey(of: secret)!
    let shown = try await b.net.endpoint(secret: secret, relay: b.relay, accepts: true)
    let list = LinkAdmitParams(devices: [], offered: [mac])
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }

    let to = OfferedLink(id: mac, relays: [offered(b.relay)])
    #expect(try await b.give(LinkOrder(dial: .init(n: 1, to: to))))
    let ring = try #require(await shown.next())
    let host = try await ring.answer()
    #expect(host.peer == b.id, "the Mac hears who calls")
    try await eventually("the answer") {
      b.reports.now.compactMap(\.dialled) == [.init(n: 1, answers: true)]
    }
    func ask() async throws -> Data {
      let stream = try await host.open()
      try await stream.write(Data("GET /bytes/5 HTTP/1.1\r\n\r\n".utf8))
      try await stream.finish()
      var got = Data()
      while true {
        let piece = try await stream.read()
        if piece.isEmpty { return got }
        got += piece
      }
    }
    #expect(try await ask().suffix(5) == bytes(5))
    #expect(pairing.connections == 1 && gateway.connections == 0)
    // By itself it is a stranger, until it is a device.
    let own = try await b.net.endpoint(secret: secret, relay: b.relay, accepts: false)
    let refused = try await own.dial(b.id)
    #expect(await refused.ended() == .notListed(word: nil))

    // Its enrolment opens the other door to its own call, and not to this connection.
    #expect(
      try await b.give(LinkOrder(allow: LinkAdmitParams(devices: [mac], offered: [mac]))))
    #expect(try await ask().suffix(5) == bytes(5))
    #expect(pairing.connections == 2 && gateway.connections == 0)
    #expect(try await b.give(LinkOrder(allow: LinkAdmitParams(devices: [mac]))))
    #expect(await host.ended() == .done, "its offer is over, which is no word on its key")
    let call = try await own.dial(b.id)
    try await eventually("it calls by itself") { b.reports.now.last?.state?.open == 1 }
    call.close(.done)
    #expect(b.net.dials.count { $0 == mac } <= 2, "once here, once on this relay")
    await b.program.end()
  }

  @Test("link.offered_mac: a key that is not on the list is never dialled")
  func unlistedMac() async throws {
    let b = Bench()
    let secret = LinkKeys.newSecret()
    let mac = LinkKeys.publicKey(of: secret)!
    let shown = try await b.net.endpoint(secret: secret, relay: b.relay, accepts: true)
    defer { shown.close() }
    let to = OfferedLink(id: mac, relays: [offered(b.relay)])
    // Before any list, on one without it, and on one where it is a device.
    #expect(
      try await b.give(LinkOrder(start: b.start, relays: [b.relay], dial: .init(n: 1, to: to))))
    for (n, list) in [LinkAdmitParams(devices: []), LinkAdmitParams(devices: [mac])].enumerated() {
      #expect(try await b.give(LinkOrder(allow: list, dial: .init(n: n + 2, to: to))))
    }
    #expect(
      b.reports.now.compactMap(\.dialled) == (1...3).map { .init(n: $0, answers: false) })
    #expect(!b.net.dials.contains(mac))
    await b.program.end()
  }

  @Test(
    "link.offered_mac: with our relay only nothing goes to a free one, and the network here does")
  func ownRelayOnly() async throws {
    let own = LinkRelay(kind: .own, url: "own")
    let (free, foreign) = (
      LinkRelay(kind: .free, url: "free"), LinkRelay(kind: .free, url: "foreign")
    )
    let secret = LinkKeys.newSecret()
    let mac = LinkKeys.publicKey(of: secret)!
    let list = LinkAdmitParams(devices: [], offered: [mac])
    let to = OfferedLink(id: mac, relays: [free, foreign].map(offered))

    let strict = Bench(freeRelays: ["free"], clock: HundredTimes())
    let far = try await strict.net.endpoint(secret: secret, relay: free, accepts: true)
    #expect(
      try await strict.give(
        LinkOrder(start: strict.start, allow: list, relays: [own], dial: .init(n: 1, to: to))))
    try await eventually("it cannot be reached") {
      strict.reports.now.compactMap(\.dialled) == [.init(n: 1, answers: false)]
    }
    #expect(strict.noted.relays == ["own", "here"])
    // Brought onto the same network.
    let near = try await strict.net.endpoint(secret: secret, relay: nil, accepts: true)
    let answering = Task { try await near.next()?.answer() }
    #expect(try await strict.give(LinkOrder(dial: .init(n: 2, to: to))))
    try await eventually("it is reached") {
      strict.reports.now.compactMap(\.dialled).last == .init(n: 2, answers: true)
    }
    #expect(try await answering.value?.peer == strict.id)
    #expect(strict.noted.relays == ["own", "here"])
    far.close()
    await strict.program.end()

    // With “Automatic” over a free relay that the maker knows, also where the host is on another one, and over no other.
    let auto = Bench(freeRelays: ["free"], clock: HundredTimes())
    let there = try await auto.net.endpoint(secret: secret, relay: free, accepts: true)
    let taken = Task { try await there.next()?.answer() }
    #expect(
      try await auto.give(
        LinkOrder(
          start: auto.start, allow: list, relays: [auto.relay], dial: .init(n: 1, to: to))))
    try await eventually("it is reached there") {
      auto.reports.now.compactMap(\.dialled) == [.init(n: 1, answers: true)]
    }
    #expect(try await taken.value?.peer == auto.id)
    #expect(auto.noted.relays.subtracting(["here"]) == ["one", "free"])
    await auto.program.end()
  }

  @Test func whatIsNoOrderEndsIt() async throws {
    let b = Bench()
    #expect(await !b.program.take(Data("{".utf8)))
    #expect(try await !b.give(LinkOrder(relays: [b.relay])), "nothing goes before the start")
    let bad = LinkOrder.Start(key: "AAAA", gateway: "g", pairing: "p")
    #expect(try await !b.give(LinkOrder(start: bad)))
    #expect(try await b.give(LinkOrder(start: b.start)))
    #expect(try await !b.give(LinkOrder(start: b.start)), "there is one key")
  }
}
