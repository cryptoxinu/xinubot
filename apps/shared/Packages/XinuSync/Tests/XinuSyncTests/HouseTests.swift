import Foundation
import Testing
import XinuProtocol

@testable import XinuSync

private let lamp = "prt_01JZ0000000000000000000001"

private func home() -> HouseView {
  HouseView(
    asOf: 0, place: .here, line: "Nothing is on.", rooms: [],
    parts: [
      HousePart(
        id: lamp, device: "dev_01JZ0000000000000000000009", name: "Big lamp", nameBy: .owner,
        kind: .light, icon: "light", abilities: [.power],
        state: [HouseState(ability: .power, value: .string("off"), at: 0, source: .told)],
        reach: .ok, since: 0, class: .open, choice: .ask, limits: HouseLimits(), leaveAlone: false,
        order: 0)
    ], groups: [], links: [], candidates: [], names: [],
    counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0))
}

private let on = HouseSetting(ability: .power, value: .string("on"))

/// The house over the same link as everything else: what the stream says of it, and what a tap does.
@MainActor @Suite struct HouseTests {
  private let daemon = FakeDaemon()

  private func open() async throws -> Workspace {
    await daemon.turn { $0.house = FakeHouse(home()) }
    return try await Device(daemon, id: "dev_01JZ0000000000000000000001").open()
  }

  @Test func aTapIsDoneOnceAndTheStreamSaysWhatIsSo() async throws {
    let workspace = try await open()
    var news = workspace.house.news.makeAsyncIterator()
    let answer = try await workspace.act(lamp, on)
    #expect(answer.outcomes.map(\.result) == [.confirmed])
    var states: [HouseState] = []
    while states.last?.source != .told {
      guard case .now(let now, let at)? = await news.next() else { continue }
      #expect(at != nil)
      states += now.parts.flatMap(\.state)
    }
    #expect(states.map(\.source) == [.assumed, .told])
    #expect(try await workspace.readHouse().parts[0].state[0].value == .string("on"))
    #expect(await daemon.house?.acts.count == 1)
  }

  @Test func aChangeAndANewLinkAreSaid() async throws {
    let workspace = try await open()
    var news = workspace.house.news.makeAsyncIterator()
    await daemon.houseChanged { $0.parts[0].name = "Small lamp" }
    #expect(await news.next() == .changed)
    await daemon.cut()
    #expect(await news.next() == .linked)
  }

  @Test func anAnswerThatIsLostSwitchesNothingTwice() async throws {
    let workspace = try await open()
    await daemon.turn { $0.lostRoutes = ["/house/act": 1] }
    let answer = try await workspace.act(lamp, on)
    #expect(answer.outcomes.map(\.result) == [.confirmed])
    #expect(await daemon.house?.acts.count == 1)
  }

  @Test func withNoWayToTheServerNothingLeaves() async throws {
    let workspace = try await open()
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the link is gone") {
      !workspace.link.isLive && workspace.link != .connecting
    }
    await #expect(throws: HouseError.notSent) { try await workspace.act(lamp, on) }
    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("live") { workspace.link.isLive }
    // Nothing waited for the way to come back.
    #expect(await daemon.house?.acts.isEmpty == true)
  }

  @Test func aNoOfTheServerKeepsItsReason() async throws {
    let workspace = try await open()
    await daemon.turn { $0.house?.silent = [lamp] }
    await #expect(throws: HouseError.refused(.houseNoAnswer)) { try await workspace.check(lamp) }
  }
}
