import Foundation
import Testing
import XinuProtocol

@testable import XinuRooms

/// One line of `proto/fixtures/house-wide.json`: a house as chance made it, and what the server says of it
/// (`wide.test.ts`).
private struct WideHouse: Decodable {
  struct Thing: Decodable {
    let name: String
    let nameBy: HousePart.NameBy
    let kind: HouseKind
    let abilities: [HouseAbility]
    let reach: HouseReach
    let said: [String: JSONValue]
  }
  let line: String
  let things: [Thing]

  static func all() throws -> [WideHouse] {
    let file = Story.fixtures.appending(path: "house-wide.json")
    return try JSONDecoder().decode([WideHouse].self, from: Data(contentsOf: file))
  }

  var parts: [HousePart] {
    things.enumerated().map { index, thing in
      HousePart(
        id: "prt_\(SampleHouse.ulid(index + 1))", device: "dev_\(SampleHouse.ulid(index + 1))",
        name: thing.name, nameBy: thing.nameBy, kind: thing.kind, icon: thing.kind.rawValue,
        abilities: thing.abilities,
        state: thing.abilities.compactMap { ability in
          thing.said[ability.rawValue].map {
            HouseState(ability: ability, value: $0, at: 0, source: .told)
          }
        }, reach: thing.reach, since: 0, class: .open, choice: .ask, limits: HouseLimits(),
        leaveAlone: false, order: index)
    }
  }
}

/// Two locks beside a gate, a window, a valve and an alarm: what one lock, one garage door and one lamp cannot show.
@MainActor @Suite struct WideTests {
  @Test func theAppSaysWhatTheServerSaysAndTheStripClaimsNoMore() throws {
    let houses = try WideHouse.all()
    #expect(houses.count == 300)
    for house in houses {
      let parts = house.parts
      let sum = HouseSum(parts: parts, place: .here, line: "")
      #expect(sum.sentence == house.line)
      let entries = parts.filter(\.isEntry)
      let isShut = entries.allSatisfy { part in
        part.answers
          && (part.kind == .lock
            ? part.told(.lock)?.word == "locked" : !part.isBlank && !part.isOpen)
      }
      let hasLock = parts.contains { $0.kind == .lock }
      let isGone = sum.short == "Reconnecting"
      let isLocked = sum.short.hasSuffix("door locked") || sum.short.hasSuffix("doors locked")
      #expect(isLocked == (hasLock && isShut && !isGone), "\(sum.short) | \(house.line)")
      // What is known to be open is never hidden behind what nobody knows.
      let isKnownOpen = entries.contains {
        $0.answers && ($0.isOpen || ["unlocked", "jammed"].contains($0.told(.lock)?.word))
      }
      if isKnownOpen {
        #expect(!sum.short.contains("silent"), "\(sum.short) | \(house.line)")
        #expect(!sum.short.contains("check"), "\(sum.short) | \(house.line)")
      }
      if parts.contains(where: { $0.answers && $0.isBlank && $0.canBeOn || isUnsaid($0) }) {
        #expect(!sum.short.hasPrefix("0 on"), "\(sum.short) | \(house.line)")
      }
    }
  }

  private func isUnsaid(_ part: HousePart) -> Bool {
    part.reach == .unconfirmed && part.isBlank && part.canBeOn
  }
}
