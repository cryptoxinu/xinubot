import Foundation
import Testing

@testable import XinuCompat

@Suite @MainActor struct DayRoundTests {
  @Test func dismissalDoesNotEraseAnArrival() throws {
    let name = "test." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let id = "today:one:crossing"
    let first = Crossings(defaults)
    first.arm(id, until: 9000)
    #expect(first.fired(id, now: 8000))
    let again = Crossings(defaults)
    #expect(!again.fired(id, now: 8001))
    #expect(again.pending(for: "today:one:") == [id])
    #expect(again.pending(for: "today:two:").isEmpty)
    #expect(!again.wasDelivered(id))
    again.delivered(id)
    #expect(Crossings(defaults).wasDelivered(id))
    again.acknowledge([id])
    #expect(!again.wasDelivered(id))
    #expect(again.pending(for: "today:one:").isEmpty)
  }
  @Test func travelSurvivesListFailure() async {
    var called = false
    await DayRound.exchange(lists: { throw URLError(.cannotOpenFile) }, routes: { called = true })
    #expect(called)
  }
}
