import Testing
import XinuProtocol

@testable import XinuStore

@Suite struct HouseRowTests {
  private func house(_ line: String) -> HouseView {
    HouseView(
      asOf: 1, place: .here, line: line, rooms: [], parts: [], groups: [], links: [],
      candidates: [], names: [],
      counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0))
  }

  @Test func theLastHouseIsKeptAndNoOtherOne() async throws {
    let store = try Store(.memory, of: "one")
    #expect(try await store.house() == nil)
    try await store.keepHouse(house("first"))
    try await store.keepHouse(house("second"))
    #expect(try await store.house() == house("second"))
  }

  /// What a device at home was is as private as a talk.
  @Test func itGoesWithEverythingElse() async throws {
    let store = try Store(.memory, of: "one")
    try await store.keepHouse(house("first"))
    try await store.erase()
    #expect(try await store.house() == nil)
  }
}
