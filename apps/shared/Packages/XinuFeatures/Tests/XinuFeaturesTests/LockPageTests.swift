#if os(macOS)
  import SwiftUI
  import Testing
  import XinuRooms

  /// The owner can unlock here. A bot still has to ask for a signature.
  @MainActor @Suite struct LockPageTests {
    @Test func thePageOfALockOffersUnlockAndExplainsTheSignature() async throws {
      let house = SampleHouse.design()
      let rooms = RoomsModel(host: StandInHouse(house.view))
      let following = Task { await rooms.follow() }
      defer { following.cancel() }
      try await eventually("the house was read") { !rooms.isOld }
      let words = Heard(RoomsPartSheet(model: rooms, id: house.id("Front door"))).words
      #expect(words.contains { $0.contains("Front door") }, "\(words)")
      #expect(words.contains { $0.contains("Locked since") }, "\(words)")
      #expect(words.count { $0 == "Unlock" } == 1, "\(words)")
      #expect(
        words.contains("A bot that is asked to unlock it shows you a card, and you sign it."),
        "\(words)")
    }
  }
#endif
