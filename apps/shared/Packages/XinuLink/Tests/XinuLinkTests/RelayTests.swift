import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import LinkCore
@testable import XinuLink

/// Two relays, with the host on both (R-353 to R-355).
@Suite("link.relays")
struct RelayTests {
  private static let free = LinkRelay(kind: .free, url: "free")
  private static let own = LinkRelay(kind: .own, url: "own")
  private let net = MemoryNet()
  private let phone = LinkKeys.newSecret()

  private func host(on relays: [LinkRelay] = [free, own]) async throws -> Host {
    let host = try await Host(on: net, relay: relays[0])
    for relay in relays.dropFirst() {
      let place = try await net.endpoint(secret: host.secret, relay: relay, accepts: true)
      Task { await host.forwarder.serve(place) }
    }
    host.forwarder.allow(AllowList(devices: [key(phone)]))
    return host
  }

  private func way(
    to host: Host, _ choice: LinkChoice = .auto, relays: [LinkRelay] = [own, free],
    others: [String] = [], factor: Int = 10, whole: Set<Duration> = []
  ) -> LinkTransport {
    LinkTransport(
      to: LinkPlace(id: host.place.id, relays: relays), secret: phone, carrier: net, choice: choice,
      others: others, network: Network(), clock: FastClock(factor: factor, whole: whole))
  }

  /// As the app does it: again until it is through.
  private func ask(_ way: LinkTransport, _ path: String = "/bytes/1") async throws {
    try await eventually("an answer") {
      (try? await way.send(request("GET", path)).status) == 200
    }
  }

  @Test("the free relay comes first, and ours is asked when that has not answered after a while")
  func freeFirst() async throws {
    let host = try await host()
    defer { host.end() }
    let first = way(to: host, whole: FastClock.requests)
    try await ask(first)
    #expect(first.state == .free && net.dialled == ["free"])
    try await Task.sleep(for: LinkLine.second + .milliseconds(500))
    #expect(net.dialled == ["free"], "ours was not needed")

    net.change { $0.silentRelays = ["free"] }
    let second = way(to: host)
    let start = ContinuousClock.now
    try await ask(second)
    #expect(second.state == .own && start.duration(to: .now) >= LinkLine.second / 10)
  }

  @Test("link.only: a choice dials its own relay and no other, whatever fails")
  func only() async throws {
    let host = try await host()
    defer { host.end() }
    for (choice, relay) in [(LinkChoice.own, "own"), (.free, "free")] {
      net.change { $0.deadRelays = [relay] }
      let before = net.dialled.count
      let way = way(to: host, choice, others: choice == .own ? ["free"] : [], factor: 20)
      await #expect(throws: TransportError.unreachable) {
        try await way.send(request("GET", "/bytes/1"))
      }
      #expect(way.way == .none && Set(net.dialled.dropFirst(before)) == [relay])
      net.change { $0.deadRelays = [] }
      try await ask(way)
      #expect(way.way == (choice == .own ? .own : .free))
      way.close()
    }
  }

  @Test("link.only: a choice that the place names holds from the first call on")
  func onlyFromTheStart() async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.deadRelays = ["own"] }
    let way = LinkTransport(
      to: LinkPlace(id: host.place.id, relays: [Self.free, Self.own], choice: .own),
      secret: phone, carrier: net, others: ["free"], network: Network(),
      clock: FastClock(factor: 20))
    await #expect(throws: TransportError.unreachable) {
      try await way.send(request("GET", "/bytes/1"))
    }
    #expect(Set(net.dialled) == ["own"])
  }

  @Test("link.sick: a relay that passes small packets and loses large ones is left")
  func losesLarge() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 20, whole: FastClock.requests)
    try await ask(way)
    #expect(way.way == .free)
    net.change { $0.losesLarge = ["free"] }
    try await ask(way)
    way.woke()
    try await eventually("over ours") { way.way == .own }
    // It answers small questions still, and is not taken back for that.
    way.rested()
    way.woke()
    try await Task.sleep(for: .milliseconds(500))
    #expect(way.way == .own)
  }

  @Test("link.sick: a request that was given up leads to the other relay, whatever else goes on")
  func givenUp() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 20, whole: FastClock.answers)
    try await ask(way)
    #expect(way.way == .free)
    await #expect(throws: (any Error).self) { try await way.send(request("GET", "/never")) }
    try await eventually("over ours") { way.way == .own }
    try await ask(way)
  }

  @Test(
    "link.sick: what is asked after a silent request does not go over the line that died under it")
  func diedUnder() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 20, whole: FastClock.answers)
    try await ask(way)
    net.deaden()
    await #expect(throws: TransportError.hostSilent) {
      try await way.send(request("GET", "/bytes/1"))
    }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
  }

  @Test("link.sick: after a loss a relay that takes the call and passes nothing on is not taken")
  func takesOnly() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    net.change { $0.takesOnly = ["free"] }
    try await eventually("over ours") {
      _ = try? await way.send(request("GET", "/bytes/1"))
      return way.way == .own
    }
    for round in 0..<5 {
      net.cut("own")
      try await ask(way)
      #expect(way.way == .own, "round \(round)")
    }
  }

  @Test(
    "link.relay_fails: 20 times a relay goes, hanging up or silent, and the other one takes over")
  func relayFails() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    way.woke()
    try await ask(way)
    for round in 0..<20 {
      let (now, other) = way.way == .free ? ("free", LinkWay.own) : ("own", LinkWay.free)
      try await Task.sleep(for: .milliseconds(Int.random(in: 0...80)))
      let start = ContinuousClock.now
      if round.isMultiple(of: 2) {
        net.change { $0.deadRelays = [now] }
        net.cut(now)
      } else {
        // Nobody asks for anything. That it is dead is noticed all the same.
        net.change { $0.silentRelays = [now] }
      }
      if round.isMultiple(of: 2) { try await ask(way) }
      try await eventually("round \(round): over the other one") { way.way == other }
      // Ten seconds of this clock (R-355), and room for a busy machine.
      #expect(start.duration(to: .now) < .seconds(5), "round \(round)")
      try await ask(way)
      net.change { ($0.deadRelays, $0.silentRelays) = ([], []) }
    }
  }

  @Test("a busy daemon keeps the verified line alive and the waiting request goes through")
  func greetingLimit() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 2, whole: FastClock.answers)
    defer { way.close() }
    let key = host.gateway.greeting.publicKey
    way.pinDaemon(key)
    try await checkLinkGreeting(pinned: key) { try await way.send($0) }
    host.gateway.greetingLimited.withLock { $0 = true }
    way.woke()
    way.rested()
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(host.gateway.seen.requests == ["POST /v1/hello", "POST /v1/hello", "GET /bytes/1"])
    #expect(way.way == .free && net.dialled == ["free"])
  }

  @Test(
    "a busy daemon's refusal needs an earlier proof under the current pin",
    arguments: [false, true])
  func greetingLimitWithoutProof(changedPin: Bool) async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    defer { way.close() }
    let key = host.gateway.greeting.publicKey
    way.pinDaemon(key)
    if changedPin {
      try await checkLinkGreeting(pinned: key) { try await way.send($0) }
      way.pinDaemon(FakeDaemon().publicKey)
    } else {
      try await ask(way)
    }
    host.gateway.greetingLimited.withLock { $0 = true }
    way.woke()
    way.rested()
    await #expect(throws: TransportError.unreachable) {
      try await way.send(request("GET", "/bytes/1"))
    }
  }

  @Test("a busy daemon's unsigned refusal cannot prove a replacement")
  func greetingLimitAfterLoss() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    defer { way.close() }
    let key = host.gateway.greeting.publicKey
    way.pinDaemon(key)
    try await checkLinkGreeting(pinned: key) { try await way.send($0) }
    host.gateway.greetingLimited.withLock { $0 = true }
    net.cut("free")
    try await eventually("the old line is gone") { way.way == .none }
    await #expect(throws: TransportError.unreachable) {
      try await way.send(request("GET", "/bytes/1"))
    }
    #expect(way.way == .none)
    #expect(!host.gateway.seen.requests.contains("GET /bytes/1"))
  }

  @Test("a successful HTTP response without a signed greeting cannot prove a replacement")
  func unsignedGreeting() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    defer { way.close() }
    try await ask(way)
    host.gateway.unsigned.withLock { $0 = true }
    net.cut("free")
    try await eventually("the old line is gone") { way.way == .none }
    await #expect(throws: (any Error).self) { try await way.send(request("GET", "/bytes/1")) }
    #expect(way.way == .none)
  }

  @Test("a replacement must answer with the paired daemon key")
  func anotherDaemon() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host)
    defer { way.close() }
    try await ask(way)
    way.pinDaemon(FakeDaemon().publicKey)
    net.cut("free")
    try await eventually("the old line is gone") { way.way == .none }
    await #expect(throws: (any Error).self) { try await way.send(request("GET", "/bytes/1")) }
    #expect(way.way == .none)
  }

  @Test("a pending preference change cannot delay the foreground deadline")
  func preferenceDuringLoss() async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.deadRelays = ["free"] }
    let way = way(to: host, factor: 2)
    defer { way.close() }
    try await ask(way)
    #expect(way.way == .own)
    net.change {
      $0.deadRelays = []
      $0.silentRelays = ["free"]
    }
    let count = net.dials.count
    way.woke()
    try await eventually("preference dial and current check") {
      net.dials.count > count && host.gateway.seen.requests.contains { $0.hasSuffix("/v1/hello") }
    }
    _ = try await way.send(request("GET", "/bytes/1"))
    let start = ContinuousClock.now
    net.change { $0.silentRelays = ["own"] }
    try await eventually("free answers before the deadline", within: .seconds(5) / 2) {
      way.way == .free
    }
    #expect(try await way.send(request("GET", "/bytes/1")).status == 200)
    #expect(start.duration(to: .now) < .seconds(5) / 2)
  }

  @Test("link.dead_in_front: a line that dies right after a look is left within five seconds")
  func deadInFront() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 2)
    try await ask(way)
    way.woke()
    func looks() -> Int { host.gateway.seen.requests.count { $0 == "POST /v1/hello" } }
    let before = looks()
    try await eventually("a look") { looks() > before }
    let start = ContinuousClock.now
    net.change { $0.silentRelays = ["free"] }
    try await eventually("over ours") { way.way == .own }
    #expect(start.duration(to: .now) < .seconds(5) / 2)
  }

  @Test("a relay that is gone from under a connection is left, and a direct connection goes on")
  func relayGone() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, whole: FastClock.requests)
    try await ask(way)
    net.change {
      $0.isDirect = true
      $0.deadRelays = ["free", "own"]
    }
    try await Task.sleep(for: LinkLine.gone / 2)
    #expect(way.way == .direct)
    try await ask(way)
    #expect(net.dialled == ["free"])
    net.change {
      $0.isDirect = false
      $0.deadRelays = ["own"]
    }
    net.change { $0.deadRelays = ["free"] }
    try await eventually("it is noticed") { way.way == .none }
    try await ask(way)
    #expect(way.way == .own)
  }

  /// Several times: at an opening the present way is asked whether it lives, and either answer may be the first.
  @Test(
    "link.back: to the free relay at opening, without a cut in the file that is under way",
    arguments: 0..<10)
  func back(_: Int) async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.deadRelays = ["free"] }
    let way = way(to: host, factor: 5)
    try await ask(way)
    #expect(way.way == .own)
    net.change {
      $0.deadRelays = []
      $0.delay = .milliseconds(20)
    }
    let file = Server.bytes(40 * LinkLimits.piece)
    let upload = Task { try await way.send(request("POST", "/sum", file)) }
    try await eventually("it is under way") {
      host.gateway.seen.requests.contains("POST /sum")
    }
    way.woke()
    try await eventually("back on the free one") { way.way == .free }
    #expect(try await String(decoding: upload.value.body, as: UTF8.self) == sha256Hex(file))
    #expect(host.gateway.seen.requests.filter { $0 == "POST /sum" }.count == 1)
    try await eventually("then ours is let go") { net.open == 1 }
  }

  @Test("link.back: every five minutes, and a free relay that takes no question is not taken")
  func backLater() async throws {
    let host = try await host()
    defer { host.end() }
    net.change { $0.deadRelays = ["free"] }
    let way = way(to: host, factor: 400)
    try await ask(way)
    way.woke()
    try await Task.sleep(for: .milliseconds(50))
    #expect(way.way == .own)
    // Two looks for a better one, each of which it takes and does not answer.
    net.change { ($0.deadRelays, $0.takesOnly) = ([], ["free"]) }
    try await Task.sleep(for: .milliseconds(1600))
    #expect(way.way == .own)
    net.change { $0.takesOnly = [] }
    try await eventually("back on the free one") { way.way == .free }
  }

  @Test(
    "link.switch: another plan is taken once its relay has answered, and until then all goes on")
  func follow() async throws {
    let host = try await host()
    defer { host.end() }
    // Ours takes no call at first, and is called again once the limit of that has passed.
    let way = way(to: host, whole: FastClock.requests.subtracting([LinkLimits.dial]))
    try await ask(way)
    let own = LinkPlan(choice: .own, relays: [Self.own, Self.free])
    net.change { $0.silentRelays = ["own"] }
    way.woke()
    way.follow(own)
    try await Task.sleep(for: .milliseconds(200))
    #expect(way.way == .free, "ours does not answer yet")
    try await ask(way)
    net.change { $0.silentRelays = [] }
    try await eventually("over ours") { way.way == .own }
    way.follow(LinkPlan(choice: .auto, relays: own.relays))
    try await eventually("back") { way.way == .free }
    // The host has left the relay for another one.
    let next = LinkRelay(kind: .free, url: "next")
    let place = try await net.endpoint(secret: host.secret, relay: next, accepts: true)
    Task { await host.forwarder.serve(place) }
    way.follow(LinkPlan(choice: .free, relays: [next]))
    try await eventually("on the new one") { net.dialled.last == "next" && net.open == 1 }
  }

  @Test("link.apart: a try goes over one relay, and what is open is not touched")
  func apart() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, whole: FastClock.requests)
    try await ask(way)
    let plan = try #require(LinkPlan(choice: .auto, relays: [Self.own, Self.free]).only(.own))
    let trial = way.apart(plan)
    #expect(try await trial.send(request("GET", "/bytes/1")).status == 200)
    #expect(net.dialled == ["free", "own"] && way.way == .free)
    trial.close()
    try await eventually("it is gone") { net.open == 1 }
    try await ask(way)
    #expect(net.dialled.count == 2)
  }

  @Test("link.moved: a host that is on none of the known relays is looked for on the others")
  func moved() async throws {
    let host = try await host(on: [LinkRelay(kind: .free, url: "third")])
    defer { host.end() }
    // Each relay without the host costs the whole limit of a call, and the call that finds it has no longer.
    let way = way(
      to: host, relays: [Self.free], others: ["free", "second", "third"], factor: 5,
      whole: FastClock.answers.subtracting([LinkLimits.dial]))
    try await ask(way)
    #expect(way.way == .free)
    #expect(net.dialled.count == 3 && net.dialled.count { $0 == "free" } == 1)
    // A try beside the line looks there as well, or a phone that slept through the move could not choose the free one.
    let plan = try #require(LinkPlan(choice: .own, relays: [Self.free, Self.own]).only(.free))
    let trial = way.apart(plan)
    defer { trial.close() }
    try await eventually("found there") {
      (try? await trial.send(request("GET", "/bytes/1")).status) == 200
    }
  }

  @Test("link.revoked: also after a loss the phone hears that it is out, with one relay silent")
  func sentAway() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, factor: 2)
    try await ask(way)
    host.forwarder.allow(AllowList(devices: [], gone: [key(phone): "a word"]))
    net.change { $0.silentRelays = ["free"] }
    net.cut("free")
    let start = ContinuousClock.now
    for _ in 0..<2 {
      await #expect(throws: TransportError.notListed(word: "a word")) {
        try await way.send(request("GET", "/bytes/1"))
      }
    }
    // It does not wait for the silent one, which would take two and a half seconds each time.
    #expect(start.duration(to: .now) < .seconds(2))
  }

  @Test(
    "link.revoked: under our relay alone the word comes over ours, and the free one is not asked")
  func sentAwayOverOurs() async throws {
    let host = try await host()
    defer { host.end() }
    let way = way(to: host, .own, others: ["free"])
    try await ask(way)
    host.forwarder.allow(AllowList(devices: [], gone: [key(phone): "a word"]))
    net.cut("own")
    await #expect(throws: TransportError.notListed(word: "a word")) {
      try await way.send(request("GET", "/bytes/1"))
    }
    #expect(Set(net.dialled) == ["own"])
  }

  @Test("a plan puts the free relay in front, and is never without a way")
  func plans() {
    let (free, own) = (Self.free, Self.own)
    func ways(_ choice: LinkChoice, _ relays: [LinkRelay]) -> [LinkRelay] {
      LinkPlan(choice: choice, relays: relays).ways
    }
    #expect(ways(.auto, [own, free]) == [free, own])
    #expect(ways(.own, [free, own]) == [own])
    #expect(ways(.free, [own, free]) == [free])
    #expect(ways(.own, [free]) == [free])
    #expect(ways(.unknown("later"), [own, free]) == [free, own])
  }
}
