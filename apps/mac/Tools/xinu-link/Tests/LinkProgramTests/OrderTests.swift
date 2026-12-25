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

/// The program without its process.
struct Bench {
  let net = MemoryNet()
  let reports = Reports()
  let secret = LinkKeys.newSecret()
  let program: LinkProgram
  let relay = LinkRelay(kind: .free, url: "one")
  let ours = OurRelay()

  init(freeRelays: [String] = [], clock: any Clock<Duration> = ContinuousClock()) {
    program = LinkProgram(
      carrier: net, freeRelays: freeRelays, teller: ours, clock: clock,
      now: { Date(timeIntervalSince1970: 1_798_000_000) }, report: { [reports] in reports.add($0) })
  }
  var id: LinkKey { LinkKeys.publicKey(of: secret)! }
  var start: LinkOrder.Start {
    .init(key: base64url(secret), gateway: "/nowhere/g", pairing: "/nowhere/p")
  }
  func give(_ order: LinkOrder) async throws -> Bool {
    await program.take(try JSONEncoder().encode(order))
  }
}

@Suite("link.orders") struct OrderTests {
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
