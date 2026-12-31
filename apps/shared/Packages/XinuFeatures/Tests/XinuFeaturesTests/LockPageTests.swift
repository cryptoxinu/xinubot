#if os(macOS)
  import SwiftUI
  import Testing
  import XinuRooms

  /// What the owner hears about the controls on a door or a thermostat.
  @MainActor @Suite struct LockPageTests {
    private func words(for name: String, width: CGFloat) async throws -> [String] {
      let house = SampleHouse.design()
      let rooms = RoomsModel(host: StandInHouse(house.view))
      let following = Task { await rooms.follow() }
      defer { following.cancel() }
      try await eventually("the house was read") { !rooms.isOld }
      return Heard(RoomsPartSheet(model: rooms, id: house.id(name)).frame(width: width)).words
    }

    @Test func theHeatingLimitsBeginWithOnePhrase() async throws {
      let words = try await words(for: "Heating", width: 234)
      #expect(words.contains("It is set to stay between"), "\(words)")
      #expect(words.contains("Beyond that you sign each time."), "\(words)")
    }

    @Test func thePageOfALockOffersUnlockAndExplainsTheSignature() async throws {
      let words = try await words(for: "Front door", width: 400)
      #expect(words.contains { $0.contains("Front door") }, "\(words)")
      #expect(words.contains { $0.contains("Locked since") }, "\(words)")
      #expect(words.count { $0 == "Unlock" } == 1, "\(words)")
      #expect(
        words.contains("A bot that is asked to unlock it shows you a card, and you sign it."),
        "\(words)")
    }
  }
#endif
