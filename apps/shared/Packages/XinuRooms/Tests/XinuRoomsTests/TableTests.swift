import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// One line of `proto/fixtures/house-table.json`: what the real house says when a lock, a garage door and its own
/// program stand like this (`table.test.ts`).
struct Combination: Decodable, CustomTestStringConvertible, Sendable {
  let lock, garage, program: String
  let view: HouseView
  var testDescription: String { "\(lock), \(garage), \(program)" }

  static let all: [Combination] = {
    let file = Story.fixtures.appending(path: "house-table.json")
    return (try? JSONDecoder().decode([Combination].self, from: Data(contentsOf: file))) ?? []
  }()
}

/// How the way to the server stands.
private enum Way: String { case up, broken, longBroken, back }

extension CertaintyTests {
  @Test func theTableIsThere() { #expect(Combination.all.count == 72) }

  /// On no surface does a word or a sign claim more than the lock and the garage door have said last, however the two,
  /// the program of the house and the way to the server stand together.
  @Test(arguments: Combination.all)
  func noSurfaceClaimsMoreThanTheThingsSaid(_ all: Combination) async throws {
    let house = Followed(all.view)
    try await house.start()
    check(house, all, .up)
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    check(house, all, .broken)
    house.clock.pass(RoomsModel.grace)
    try await eventually("a long break") { house.model.isStale }
    check(house, all, .longBroken)
    house.host.holdsReads = true
    house.host.link = .live
    try await eventually("asked") { house.host.reads == 2 }
    check(house, all, .back)
    house.host.holdsReads = false
    try await eventually("read") { !house.model.isOld }
    check(house, all, .up)
  }

  private func check(_ house: Followed, _ all: Combination, _ way: Way) {
    let at: Comment = "\(all.testDescription), \(way.rawValue)"
    let model = house.model
    let (door, garage) = (all.view.parts[0], all.view.parts[1])
    let isUp = way == .up && all.program == "up"
    let isLockKnown = isUp && ["locked", "unlocked", "jammed"].contains(all.lock)
    let isGarageKnown = isUp && all.garage != "not_known"

    for (id, isKnown, safe, signs) in [
      (door.id, isLockKnown, "Locked", ["lock"]),
      (garage.id, isGarageKnown, "Closed", ["door.garage.closed"]),
    ] {
      let isSafe =
        isKnown && (id == door.id ? all.lock == "locked" : all.garage == "closed")
      let part = model.part(id)!
      let tile = model.look(of: part)
      let named = model.look(
        of: HouseCardPart(
          id: id, name: part.name, kind: part.kind, icon: part.icon,
          state: HouseSetting(ability: .lock, value: .string("locked")), at: 0, source: .told))
      for (line, surface) in [
        (tile.line, "tile"), (named.line, "card"), (model.line(of: part), "sheet"),
      ] {
        #expect(line.hasPrefix(safe) == isSafe, "\(at), \(surface): \(line)")
        if !isKnown {
          let isOpenAbout = ["Was ", "Not known", "No answer since "].contains {
            line.hasPrefix($0)
          }
          #expect(isOpenAbout, "\(at), \(surface): \(line)")
        }
      }
      #expect(isKnown == ![.silent, .unknown].contains(tile.look), "\(at), look: \(tile.look)")
      // The sign of a shut door stands only where that was its last word.
      if signs.contains(tile.symbol) {
        let wasSafe = id == door.id ? ["locked", "silent"] : ["closed"]
        #expect(wasSafe.contains(id == door.id ? all.lock : all.garage), "\(at), \(tile.symbol)")
      }
    }

    let isShut = isUp && all.lock == "locked" && all.garage == "closed"
    let (strip, page) = (model.shortLine, model.sentence)
    #expect(strip.contains("door locked") == isShut, "\(at), strip: \(strip)")
    #expect(page.contains("is locked") == isShut, "\(at), page: \(page)")
    #expect(!page.contains("closed") && !strip.contains("closed"), "\(at)")
    if way == .up { #expect(page == all.view.line, "\(at)") }
    guard isUp else { return }
    // What is not in order is named on the page, and the gravest of it in the strip.
    if all.lock != "locked" {
      #expect(page.localizedStandardContains("front door"), "\(at): \(page)")
    }
    if all.garage != "closed" {
      #expect(page.localizedStandardContains("garage door"), "\(at): \(page)")
    }
    let gravest =
      switch (all.lock, all.garage) {
      // What is known to be open, and then what nobody knows.
      case ("jammed", _): "door jammed"
      case (_, "open"): "Garage door is open"
      case (_, "moving"): "Garage door is moving"
      case ("unlocked", _): "door unlocked"
      case ("doesnt_know", _), ("never_heard", _): "check the lock"
      case ("silent", _): "Front door is silent"
      case (_, "not_known"): "check Garage door"
      default: "door locked"
      }
    #expect(strip.hasSuffix(gravest), "\(at), strip: \(strip)")
    // "Check again" stands beside what nobody knows about.
    let isUnknown = !isLockKnown && all.lock != "silent" || !isGarageKnown
    #expect((model.unconfirmed != nil) == isUnknown, "\(at)")
  }
}
