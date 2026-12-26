#if os(macOS)
  import SwiftUI
  import Testing
  import XinuRooms

  /// The page of a lock says how it is and has nothing that opens it. Every element is read by itself, so that a button
  /// is found by its own words and not only by those of something inside it.
  @MainActor @Suite struct LockPageTests {
    @Test func thePageOfALockHasNoUnlock() async throws {
      let house = SampleHouse.design()
      let rooms = RoomsModel(host: StandInHouse(house.view))
      let following = Task { await rooms.follow() }
      defer { following.cancel() }
      try await eventually("the house was read") { !rooms.isOld }
      let words = Heard(RoomsPartSheet(model: rooms, id: house.id("Front door"))).words
      #expect(words.contains { $0.contains("Front door") }, "\(words)")
      #expect(words.contains { $0.contains("Locked since") }, "\(words)")
      #expect(!words.contains { $0.localizedCaseInsensitiveContains("unlock") }, "\(words)")
    }
  }
#endif
