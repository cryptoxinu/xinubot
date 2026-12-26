import CryptoKit
import Foundation
import LinkCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import LinkProgram

/// Our relay, as far as its list goes.
final class OurRelay: RelayTeller {
  struct Body: Decodable {
    struct Used: Decodable, Equatable {
      let month: String
      let bytes: Int
    }
    let v: Int
    let kind: String
    let relay: String
    let at: Int
    let keys: [String]
    let removed: [String]?
    let used: Used?
  }

  let lists = Mutex<[RelayList.Request]>([])
  private let answer = Mutex<RelayList.Answer?>(.taken(december(0, 1000)))

  func tell(_ request: RelayList.Request) async -> RelayList.Answer? {
    lists.withLock { $0.append(request) }
    return answer.withLock { $0 }
  }
  func says(_ new: RelayList.Answer?) { answer.withLock { $0 = new } }
  func bodies() throws -> [Body] {
    try lists.withLock { $0 }.map { try JSONDecoder().decode(Body.self, from: $0.body) }
  }
}

private func december(_ bytes: Int, _ limit: Int) -> LinkMonth {
  LinkMonth(month: "2026-12", bytes: bytes, limit: limit)
}

extension Bench {
  fileprivate var own: LinkOwn {
    LinkOwn(url: "https://own.example/", month: "2026-12", bytes: 0, limit: 1000)
  }
  fileprivate var state: LinkReport.State? { reports.now.last { $0.state != nil }?.state }
}

@Suite("link.our_relay") struct OurRelayTests {
  @Test("link.offered_mac: let onto our relay, and with that alone never dialled over the free one")
  func newMac() async throws {
    let b = Bench(freeRelays: ["one"], clock: HundredTimes())
    let secret = LinkKeys.newSecret()
    let mac = LinkKeys.publicKey(of: secret)!
    var own = b.own
    own.only = true
    let list = LinkAdmitParams(devices: [], offered: [mac], own: own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("on both") { b.state == .init(own: true, free: true) }
    try await eventually("our relay knows it") { try b.ours.bodies().last?.keys == [mac] }

    let to = OfferedLink(
      id: mac, relays: [.init(kind: .free, url: b.relay.url), .init(kind: .own, url: own.url)])
    func answers(_ n: Int) -> Bool? {
      b.reports.now.compactMap(\.dialled).last { $0.n == n }?.answers
    }
    let free = try await b.net.endpoint(secret: secret, relay: b.relay, accepts: true)
    #expect(try await b.give(LinkOrder(dial: .init(n: 1, to: to))))
    try await eventually("it stands on the free one alone") { answers(1) == false }
    free.close()

    let ours = try await b.net.endpoint(
      secret: secret, relay: LinkRelay(kind: .own, url: own.url), accepts: true)
    let taken = Task { try await ours.next()?.answer() }
    #expect(try await b.give(LinkOrder(dial: .init(n: 2, to: to))))
    try await eventually("over ours") { answers(2) == true }
    #expect(try await taken.value?.peer == b.id)
    await b.program.end()
  }

  @Test("relay.keys: our relay gets the signed list at each change, and the time in it only rises")
  func theList() async throws {
    let b = Bench()
    let (phone, code) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    var own = b.own
    own.bytes = 30
    let list = LinkAdmitParams(devices: [phone], code: code, own: own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("on both") { b.state == .init(own: true, free: true) }
    try await eventually("it was told") { try !b.ours.bodies().isEmpty }
    let first = try #require(try b.ours.bodies().first)
    #expect(first.v == 1 && first.kind == "relay_keys" && first.relay == own.url)
    #expect(first.keys == [code, phone] && first.used == .init(month: "2026-12", bytes: 30))
    let request = try #require(b.ours.lists.withLock { $0.first })
    #expect(request.url.absoluteString == "https://own.example/keys" && request.host == b.id)
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: b.secret).publicKey
    let signature = try #require(Data(base64Encoded: request.signature))
    #expect(key.isValidSignature(signature, for: Data("XINU1RELAYKEYS\n".utf8) + request.body))
    #expect(try await b.give(LinkOrder(allow: LinkAdmitParams(devices: [], own: own))))
    try await eventually("nobody is on it") { try b.ours.bodies().last?.keys.isEmpty == true }
    // The clock of this test stands still.
    let times = try b.ours.bodies().map(\.at)
    #expect(times == times.sorted() && Set(times).count == times.count)
    await b.program.end()
  }

  @Test("relay.month: at the limit our relay counts as down, and at a higher one it is back")
  func month() async throws {
    let b = Bench()
    let list = LinkAdmitParams(devices: [], own: b.own)
    b.ours.says(.taken(december(1000, 5000)))
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("the host hears of it") {
      b.reports.now.contains { $0.month == december(1000, 5000) && $0.monthOf == b.own.url }
    }
    try await eventually("no place there") { b.state == .init(free: true) }
    // One that was restarted begins at nothing, and is told what it had.
    b.ours.says(.taken(december(0, 5000)))
    var more = list
    more.own?.bytes = 1000
    more.own?.limit = 2000
    #expect(try await b.give(LinkOrder(allow: more)))
    try await eventually("it is back") { b.state == .init(own: true, free: true) }
    try await eventually("the larger figure") {
      try b.ours.bodies().last?.used == .init(month: "2026-12", bytes: 1000)
    }
    await b.program.end()
  }

  @Test func aRelayThatDoesNotKnowThisHostIsSaid() async throws {
    let b = Bench()
    b.ours.says(.refused)
    let list = LinkAdmitParams(devices: [], own: b.own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("refused") { b.state?.refused == true }
    b.ours.says(.taken(december(0, 1000)))
    var next = list
    next.code = String(repeating: "c", count: 64)
    #expect(try await b.give(LinkOrder(allow: next)))
    try await eventually("known") { b.state?.refused == nil }
    await b.program.end()
  }

  @Test("relay.removed: a removed device may still come to hear it, for a day more or a month")
  func removed() async throws {
    let b = Bench(clock: HundredTimes())
    let start = b.time.value
    let hour = 3600.0
    let phone = LinkKeys.newSecret()
    let (heard, never) = (LinkKeys.publicKey(of: phone)!, String(repeating: "d", count: 64))
    let old = String(repeating: "e", count: 64)
    func gone(_ key: LinkKey, until hours: Double?) -> LinkGone {
      LinkGone(
        key: key, word: "a word",
        until: hours.map { Int((start + $0 * hour).timeIntervalSince1970 * 1000) })
    }
    /// The first list that was made at that time.
    func first(after hours: Double) async throws -> OurRelay.Body {
      let time = start + hours * hour
      b.time.set(time)
      let least = Int(time.timeIntervalSince1970 * 1000)
      try await eventually("a list after \(hours) hours") {
        try b.ours.bodies().contains { $0.at >= least }
      }
      return try #require(try b.ours.bodies().first { $0.at >= least })
    }
    let list = LinkAdmitParams(
      devices: [], gone: [gone(heard, until: 48), gone(never, until: 48), gone(old, until: nil)],
      own: b.own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("told") { try b.ours.bodies().last?.removed == [heard, never] }
    #expect(try b.ours.bodies().allSatisfy { $0.keys.isEmpty })

    let endpoint = try await b.net.endpoint(secret: phone, relay: b.relay, accepts: false)
    let connection = try await endpoint.dial(b.id)
    #expect(await connection.ended() == .notListed(word: "a word"))
    let count = try b.ours.bodies().count
    try await eventually("two more minutes") { try b.ours.bodies().count >= count + 2 }
    #expect(try await first(after: 23).removed == [heard, never])
    #expect(try await first(after: 25).removed == [never])
    #expect(try await first(after: 49).removed == nil)
    await b.program.end()
  }

  @Test("relay.clock: a wrong clock is said as such, and set right it is no hindrance afterwards")
  func clock() async throws {
    let b = Bench()
    let right = b.time.value
    b.time.set(right + 1e8)
    b.ours.says(.untimely)
    let list = LinkAdmitParams(devices: [], own: b.own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("refused, and its place taken") {
      b.state?.own == true && b.state?.refused == true && b.state?.clockOff == true
    }
    b.time.set(right)
    b.ours.says(.taken(december(0, 1000)))
    var next = list
    next.code = String(repeating: "c", count: 64)
    #expect(try await b.give(LinkOrder(allow: next)))
    try await eventually("taken") { b.state?.refused == nil && b.state?.clockOff == nil }
    let at = try #require(try b.ours.bodies().last).at
    #expect(abs(Double(at) - right.timeIntervalSince1970 * 1000) < 1000)
    await b.program.end()
  }

  @Test("relay.left: a relay that is no longer used hears that nobody may use it any more")
  func left() async throws {
    let b = Bench(clock: HundredTimes())
    let phone = String(repeating: "a", count: 64)
    let list = LinkAdmitParams(devices: [phone], own: b.own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("it knows the phone") { try b.ours.bodies().last?.keys == [phone] }
    b.ours.says(nil)
    #expect(try await b.give(LinkOrder(allow: LinkAdmitParams(devices: [phone]))))
    func words() throws -> [OurRelay.Body] {
      try b.ours.bodies().filter { $0.keys.isEmpty && $0.used == nil }
    }
    try await eventually("again, since it did not answer") { try words().count >= 2 }
    b.ours.says(.taken(december(0, 1000)))
    let last = try #require(try words().last)
    #expect(last.relay == b.own.url)
    #expect(try b.ours.bodies().allSatisfy { $0.keys.isEmpty || $0.at < last.at })
    let sent = try words().count
    try await Task.sleep(for: .milliseconds(1500))
    #expect(try words().count <= sent + 1, "it has heard it")
    await b.program.end()
  }

  @Test(
    "link.direct: a relay that is left cuts nobody off who is on it directly, and takes nobody new")
  func leftDirectly() async throws {
    let b = Bench(clock: HundredTimes())
    let (phone, late) = (LinkKeys.newSecret(), LinkKeys.newSecret())
    let list = LinkAdmitParams(devices: [phone, late].map { LinkKeys.publicKey(of: $0)! })
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }
    b.net.change { $0.isDirect = true }
    let connection = try await b.net.endpoint(secret: phone, relay: b.relay, accepts: false)
      .dial(b.id)
    try await eventually("it is open") { b.state?.open == 1 }
    #expect(try await b.give(LinkOrder(relays: [LinkRelay(kind: .free, url: "two")])))
    try await eventually("two places taken") { b.net.endpointsMade >= 3 }
    // Longer than between two looks.
    try await Task.sleep(for: .milliseconds(300))
    #expect(b.net.open == 1)
    let second = try await b.net.endpoint(secret: late, relay: b.relay, accepts: false)
    await #expect(throws: LinkError.self) { try await second.dial(b.id) }
    connection.close(.done)
    try await eventually("then it is over") { b.net.open == 0 && b.state?.open == 0 }
    await b.program.end()
  }

  @Test("link.switch: a probe over our relay comes with a key that the relay knows for that long")
  func probe() async throws {
    let b = Bench()
    let list = LinkAdmitParams(devices: [], own: b.own)
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("on ours") { b.state?.own == true }
    let own = LinkRelay(kind: .own, url: b.own.url)
    #expect(try await b.give(LinkOrder(probe: .init(n: 4, relay: own))))
    try await eventually("answered") {
      b.reports.now.compactMap(\.probed) == [.init(n: 4, answers: true)]
    }
    let guests = try b.ours.bodies().flatMap(\.keys)
    #expect(Set(guests).count == 1 && !guests.contains(b.id))
    #expect(b.net.dials == [b.id])
    try await eventually("and is forgotten") { try b.ours.bodies().last?.keys.isEmpty == true }
    b.ours.says(nil)
    #expect(try await b.give(LinkOrder(probe: .init(n: 5, relay: own))))
    try await eventually("no answer") {
      b.reports.now.compactMap(\.probed).last == .init(n: 5, answers: false)
    }
    await b.program.end()
  }

  @Test("link.renewed: a silent relay gets a new place, and one that stays away another relay")
  func renewal() async throws {
    let b = Bench(freeRelays: ["one", "other"], clock: HundredTimes())
    let list = LinkAdmitParams(devices: [])
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }
    let before = b.net.endpointsMade
    b.net.change { $0.deadRelays = ["one"] }
    try await eventually("made anew, more than once") { b.net.endpointsMade >= before + 2 }
    #expect(b.reports.now.allSatisfy { $0.chosen == nil }, "that is too early to leave it")
    try await eventually("another one") {
      b.reports.now.contains { $0.chosen == LinkRelay(kind: .free, url: "other") }
    }
    await b.program.end()
  }

  @Test("link.renewed: nobody who is on it directly is cut off for a silent relay")
  func directStays() async throws {
    let b = Bench(clock: HundredTimes())
    let phone = LinkKeys.newSecret()
    let list = LinkAdmitParams(devices: [LinkKeys.publicKey(of: phone)!])
    #expect(try await b.give(LinkOrder(start: b.start, allow: list, relays: [b.relay])))
    try await eventually("ready") { b.reports.now.contains { $0.ready != nil } }
    let connection = try await b.net.endpoint(secret: phone, relay: b.relay, accepts: false)
      .dial(b.id)
    try await eventually("it is open") { b.state?.open == 1 }
    b.net.change {
      $0.isDirect = true
      $0.deadRelays = ["one"]
    }
    // Three times as long as a place may be silent.
    try await Task.sleep(for: .milliseconds(600))
    #expect(b.net.open == 1)
    let before = b.net.endpointsMade
    connection.close(.done)
    try await eventually("then it is made anew") { b.net.endpointsMade > before }
    await b.program.end()
  }
}
