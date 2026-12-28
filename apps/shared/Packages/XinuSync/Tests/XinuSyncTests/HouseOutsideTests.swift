import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

private let lamp = "prt_01JZ0000000000000000000001"
private let door = "prt_01JZ0000000000000000000002"
private let heater = "prt_01JZ0000000000000000000003"
private let evening = "grp_01JZ0000000000000000000001"

/// A widget, a control or Siri asks the house while the app is locked: with the key of the phone and without its store.
@MainActor @Suite(.timeLimit(.minutes(2))) struct HouseOutsideTests {
  private let daemon = FakeDaemon()

  private func part(
    _ id: PartId, _ name: String, _ kind: HouseKind, _ ability: HouseAbility, _ value: String,
    _ kindOf: HouseClass = .open
  ) -> HousePart {
    HousePart(
      id: id, device: "dev_01JZ0000000000000000000009", name: name, nameBy: .owner, kind: kind,
      icon: kind.rawValue, abilities: [ability],
      state: [HouseState(ability: ability, value: .string(value), at: 0, source: .told)],
      reach: .ok, since: 0, class: kindOf, choice: .ask, limits: HouseLimits(), leaveAlone: false,
      order: 0)
  }

  private func locked(way: (any Transport)? = nil) async throws -> Client {
    let house = HouseView(
      asOf: 0, place: .here, line: "", rooms: [],
      parts: [
        part(lamp, "Big lamp", .light, .power, "off"),
        part(door, "Front door", .lock, .lock, "unlocked", .guarded),
        part(heater, "Heater", .plug, .power, "off", .guarded),
      ],
      groups: [
        HouseGroup(
          id: evening, name: "Evening", kind: .scene,
          members: [
            HouseMember(
              part: lamp, set: [HouseSetting(ability: .power, value: .string("on"))])
          ])
      ], links: [], candidates: [], names: [],
      counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0))
    await daemon.turn { $0.house = FakeHouse(house) }
    // Never started: no store is open, as on a phone that the system woke for this.
    return try await Device(
      daemon, id: "dev_01JZ0000000000000000000001", clock: ContinuousClock(), way: way
    ).client
  }

  @Test func aLampIsSwitchedByTheRequestOfATile() async throws {
    let client = try await locked()
    let answer = await client.atHome(.power(lamp, on: true))
    #expect(answer.end == .done)
    #expect(answer.house?.parts[0].state.map(\.value) == [.string("on")])
    let asked = try #require(await daemon.house?.acts.first)
    #expect(asked.part == lamp && asked.ability == .power && asked.value == .string("on"))
    let (tapped, until) = (try #require(asked.tTap), try #require(asked.until))
    #expect(until - tapped == 5000, "after that nobody waits for it")
    #expect(await daemon.house?.acts.count == 1)
  }

  @Test func aSceneAndALockGoTheSameWay() async throws {
    let client = try await locked()
    #expect(await client.atHome(.scene(evening)).end == .done)
    let answer = await client.atHome(.lock(door))
    #expect(answer.end == .done)
    #expect(answer.house?.parts[1].state.map(\.value) == [.string("locked")])
    #expect(await daemon.house?.acts.map(\.value) == [.string("on"), .string("locked")])
  }

  /// What needs a signature is not even asked for.
  @Test func whatIsGuardedGoesOnInTheApp() async throws {
    let client = try await locked()
    #expect(await client.atHome(.power(heater, on: true)).end == .needsApp)
    #expect(await client.atHome(.power(door, on: true)).end == .needsApp)
    #expect(await daemon.house?.acts.isEmpty == true)
  }

  @Test func whatIsGoneOrSilentIsSaid() async throws {
    let client = try await locked()
    #expect(await client.atHome(.power("prt_gone", on: true)).end == .isGone)
    await daemon.turn { $0.house?.silent = [lamp] }
    let answer = await client.atHome(.power(lamp, on: true))
    #expect(answer.end == .silent(["Big lamp"]))
    #expect(answer.house?.parts[0].state.map(\.value) == [.string("off")], "as it was")
  }

  @Test func withoutAWayNothingLeavesAndThatIsSaid() async throws {
    let client = try await locked()
    await daemon.turn { $0.unreachable = .hostSilent }
    #expect(await client.atHome(.power(lamp, on: true)) == OutsideAnswer(end: .noWay, house: nil))
    #expect(await client.houseOutside() == nil)
  }

  /// It was asked for, and its answer was lost on the way.
  @Test func anAnswerThatIsLostIsNotCalledNotSent() async throws {
    let client = try await locked()
    await daemon.turn { $0.lostRoutes = ["/house/act": .max] }
    #expect(await client.atHome(.power(lamp, on: true)).end == .noWord)
    #expect(await daemon.house?.acts.count == 1)
  }

  @Test func theAddressOfTheRoomsOpensThem() {
    #expect(AppLink(URL(string: "xinubot://rooms")!) == .rooms)
    #expect(AppLink(AppLink.rooms.url) == .rooms)
    #expect(AppLink(AppLink.part("prt_1").url) == .part("prt_1"))
    #expect(AppLink(URL(string: "xinubot://rooms/prt_1/open")!) == nil)
  }
}
