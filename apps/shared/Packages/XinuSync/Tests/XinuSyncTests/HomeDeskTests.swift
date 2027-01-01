import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity

@testable import XinuSync

/// The phone tells when its owner leaves and comes home, and says nothing else of where they are.
@MainActor @Suite(.closesFirst, .timeLimit(.minutes(2))) struct HomeDeskTests {
  private struct NoWay: Error {}

  /// What went out, and how many of the next tries fail.
  @MainActor private final class Server {
    var heard: [HomeBook.Said] = []
    var tries = 0
    var fails = 0
    func hear(_ said: HomeBook.Said) throws {
      tries += 1
      if fails > 0 {
        fails -= 1
        throw NoWay()
      }
      heard.append(said)
    }
    var words: [HomeWord] { heard.map(\.word) }
  }

  private let start = Date(timeIntervalSince1970: 1_798_800_000)
  private let region = TestRegion()
  private let records = MemoryHomeRecords()
  private let server = Server()
  private let slept = Slept()

  private func desk(_ region: TestRegion? = nil) -> HomeDesk {
    HomeDesk(
      HomeWatch(region: region ?? self.region, records: records), clock: QuickClock(),
      now: { [slept] in slept.date }, send: { [server] in try server.hear($0) })
  }

  @Test func itNamesTheHouseUntilAnotherIsChosen() async throws {
    let desk = desk()
    desk.open()
    await desk.turnOn(home: "lake")
    region.crosses(.away, at: slept.date.addingTimeInterval(60))
    try await eventually("away from the lake") { server.words == [.home, .away] }
    #expect(server.heard.map(\.home) == ["lake", "lake"])
    await desk.turnOn()
    #expect(server.words == [.home, .away, .unknown, .home])
    #expect(server.heard.map(\.home) == ["lake", "lake", "lake", nil])
  }

  @Test func whoTurnsItOnIsHomeAndIsSeenLeaving() async throws {
    let desk = desk()
    desk.open()
    #expect(!desk.isOn && server.tries == 0, "nothing is said before the owner wants it")
    await desk.turnOn()
    #expect(desk.works && desk.isTold)
    #expect(region.watched == HomePlace(lat: 51.5, lon: -0.14))
    #expect(server.words == [.home])

    let left = slept.date.addingTimeInterval(60)
    region.crosses(.away, at: left)
    try await eventually("the server hears it") { server.words == [.home, .away] }
    #expect(server.heard.last?.at == left, "the time is that of the crossing")
    #expect(region.wakes >= 2, "the system must not lay the app to rest before it is out")
    region.crosses(.away, at: left.addingTimeInterval(5))
    region.crosses(.home, at: left.addingTimeInterval(600))
    try await eventually("and that they are back") { server.words == [.home, .away, .home] }
  }

  /// On the doorstep the phone changes its network.
  @Test func aFirstTryWithoutANetworkIsNotTheLast() async throws {
    let desk = desk()
    await desk.turnOn()
    server.fails = 2
    desk.open()
    region.crosses(.away, at: slept.date.addingTimeInterval(60))
    try await eventually("it got through") { server.words == [.home, .away] }
    #expect(server.tries == 4)
  }

  @Test func whatNeverGotThroughGoesAtTheNextLookWithItsOwnTime() async throws {
    let first = desk()
    await first.turnOn()
    server.fails = 100
    first.open()
    let left = slept.date.addingTimeInterval(60)
    region.crosses(.away, at: left)
    try await eventually("it gave up for now") {
      server.tries == 1 + HomeDesk.pauses.count + 1 && !first.isTold
    }
    server.fails = 0
    // The app was ended, and starts again.
    let next = desk(TestRegion())
    next.open()
    await next.look().value
    #expect(server.words == [.home, .away])
    #expect(server.heard.last?.at == left)
    #expect(next.isTold)
  }

  @Test func theSameWordGoesAgainAfterADayAndNotBefore() async {
    let desk = desk()
    await desk.turnOn()
    slept.set(HomeDesk.again - 60)
    await desk.look().value
    #expect(server.words == [.home])
    slept.set(HomeDesk.again + 60)
    await desk.look().value
    #expect(server.words == [.home, .home])
  }

  @Test func whoTurnsItOffIsNeitherHomeNorAway() async throws {
    let desk = desk()
    desk.open()
    await desk.turnOn()
    await desk.turnOff()
    #expect(!desk.isOn && region.watched == nil)
    #expect(server.words == [.home, .unknown])
    #expect(try records.read().place == nil, "the place is gone from the phone")
    region.crosses(.away, at: slept.date.addingTimeInterval(60))
    region.allows(.always)
    slept.set(HomeDesk.again * 3)
    await desk.look().value
    #expect(server.words == [.home, .unknown], "what is still on its way is not told")
  }

  /// A phone that says "away" for ever would let the house do things around somebody who is there.
  @Test(arguments: [HomePermission.refused, .whileOpen, .rough, .unasked])
  func aPermissionThatIsTakenAwayIsTold(_ now: HomePermission) async throws {
    let desk = desk()
    await desk.turnOn()
    region.crosses(.away, at: slept.date.addingTimeInterval(1))
    desk.open()
    try await eventually("away") { server.words == [.home, .away] }
    slept.set(10)
    region.permission = now
    await desk.look().value
    #expect(server.words == [.home, .away, .unknown])
    #expect(desk.isOn && !desk.works)
    #expect(region.ends == 0)
    region.allows(.always)
    try await eventually("it is watched again") { desk.works }
    #expect(region.ends == 1 && region.watched != nil, "only a new watch says how it is now")
    region.crosses(.home, at: slept.date.addingTimeInterval(20))
    try await eventually("and told") { server.words.last == .home }
  }

  @Test func withoutAlwaysNothingIsClaimed() async throws {
    let region = TestRegion(.unasked, answers: .whileOpen)
    let desk = desk(region)
    desk.open()
    await desk.turnOn()
    #expect(desk.isOn && !desk.works && region.watched == nil)
    #expect(server.words == [.unknown])
    // The owner answers the second question of the system a moment later.
    region.allows(.always)
    try await eventually("it is watched") { region.watched != nil }
    region.crosses(.home, at: slept.date.addingTimeInterval(5))
    try await eventually("and told") { server.words == [.unknown, .home] }
  }

  @Test func whatDoesNotWorkSaysSoAndTurnsNothingOn() async {
    let lost = TestRegion(here: nil)
    let desk = desk(lost)
    await desk.turnOn()
    #expect(desk.trouble == .notFound && !desk.isOn)
    lost.here = Here(lat: 1, lon: 2, accuracy: 40)
    records.breaks.withLock { $0 = true }
    await desk.turnOn()
    #expect(desk.trouble == .notKept && !desk.isOn && lost.watched == nil)
    let refused = self.desk(TestRegion(.unasked, answers: .refused))
    await refused.turnOn()
    #expect(!refused.isOn && refused.permission == .refused)
    #expect(server.tries == 0)
  }

  @Test func aRoughPlaceTurnsNothingOn() async {
    let desk = desk(TestRegion(.unasked, answers: .rough))
    await desk.turnOn()
    #expect(!desk.isOn && desk.permission == .rough && desk.trouble == nil)
  }

  @Test func anotherServerHearsItAtOnce() async throws {
    let desk = desk()
    await desk.turnOn()
    desk.tellAnew()
    try await eventually("it is told again") { server.words == [.home, .home] }
  }

  // MARK: Over the wire

  private final class Heard: Sendable { let bodies = Mutex<[JSONObject]>([]) }

  private func listening() async -> (FakeDaemon, Heard) {
    let (daemon, heard) = (FakeDaemon(), Heard())
    await daemon.turn {
      $0.beside = { method, path, fields in
        guard method == "POST", path == "/house/presence" else { return nil }
        heard.bodies.withLock { $0.append(fields) }
        return Data(#"{"ok":true}"#.utf8)
      }
    }
    return (daemon, heard)
  }

  /// The server knows this phone as a new device then, which has said nothing.
  @Test func aNewPairingIsToldWithoutWaitingForTheNextDay() async throws {
    let (daemon, heard) = await listening()
    let phone = Phone(
      [daemon], folder: Opened.folder(), home: HomeWatch(region: region, records: records))
    await phone.client.start()
    let first = try await phone.pair(.first, daemon)
    await phone.client.home?.turnOn()
    #expect(heard.bodies.withLock { $0.count } == 1)
    await daemon.showCode()
    let second = try await phone.pair(.newKeys, daemon)
    #expect(first.deviceId != second.deviceId)
    try await eventually("the new device says it") { heard.bodies.withLock { $0.count == 2 } }
    let devices = await daemon.seen.filter { $0.path == "/house/presence" }.map(\.device)
    #expect(devices == [first.deviceId, second.deviceId])
    #expect(heard.bodies.withLock { $0.last?["state"] } == .string("home"))
    await phone.client.wipe()
  }

  /// In a pocket the phone is locked, and its store cannot be opened.
  @Test func aLockedPhoneTellsItWithoutItsStore() async throws {
    let (daemon, heard) = await listening()
    let phone = try await Device(
      daemon, id: "dev_01JZ0000000000000000000001", mirror: LockedVault(),
      home: HomeWatch(region: region, records: records))
    let desk = try #require(phone.client.home)
    await desk.turnOn()
    let left = Date().addingTimeInterval(1)
    region.crosses(.away, at: left)
    desk.open()
    try await eventually("both went out") { heard.bodies.withLock { $0.count == 2 } }
    let bodies = heard.bodies.withLock { $0 }
    #expect(bodies.map { $0["state"] } == [.string("home"), .string("away")])
    #expect(bodies.last?["at"] == .integer(Int64(left.millis)))
    for body in bodies {
      #expect(Set(body.keys) == ["clientOpId", "state", "at"], "no place leaves the phone")
    }
  }

  @Test func anEndedPairingForgetsWhereHomeIs() async throws {
    let phone = try await Device(
      FakeDaemon(), id: "dev_01JZ0000000000000000000001",
      home: HomeWatch(region: region, records: records))
    try records.write(
      HomeBook(place: HomePlace(lat: 1, lon: 2), now: .init(.home, at: start)))
    _ = try await phone.open()
    await phone.client.wipe()
    #expect(try records.read() == HomeBook())
    #expect(region.watched == nil && phone.client.home?.isOn == false)
  }

  /// No file of this phone can be opened.
  private struct LockedVault: MirrorVault {
    var persistent: Bool { true }
    func open(_ pairing: PairingId) -> StoreLocation {
      Issue.record("the store was opened")
      return MemoryVault().open(pairing)
    }
    func move(_ pairing: PairingId, to other: PairingId) throws {}
    func lock() {}
    func destroy() throws {}
  }
}
