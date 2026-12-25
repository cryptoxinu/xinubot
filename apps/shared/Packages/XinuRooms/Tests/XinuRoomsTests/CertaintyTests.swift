import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// How sure a thing is (R-537): what is not of now, not in its order or not confirmed is never shown as so.
@MainActor @Suite struct CertaintyTests {
  private func told(_ part: inout HousePart, _ ability: HouseAbility, _ value: JSONValue) {
    part.state.removeAll { $0.ability == ability }
    part.state.append(
      HouseState(ability: ability, value: value, at: SampleHouse.evening + 900, source: .told))
  }
  private let locked = HouseSetting(ability: .lock, value: .string("locked"))
  private func open(_ change: (inout SampleHouse) -> Void) async throws -> Followed {
    var sample = SampleHouse.design()
    change(&sample)
    let house = Followed(sample)
    try await house.start()
    return house
  }

  @Test func aLockThatEndsWithoutAWordSaysSo() async throws {
    let house = try await open { $0.change("Front door") { told(&$0, .lock, .string("unlocked")) } }
    let door = house.id("Front door")
    house.host.ending = .success(.init(rawValue: "sent"))
    house.model.act(door, locked)
    try await eventually("moves") { house.clock.waits.contains(RoomsModel.moveEnd) }
    house.host.tell(door) { $0.asked = locked }
    try await Task.sleep(for: .milliseconds(100))
    house.host.tell(door) { $0.asked = nil }
    try await eventually("ended") { !house.look("Front door").isWaiting }
    #expect(house.look("Front door").line != "Unlocked", "the act ended without a word")
  }

  @Test func aLateAnswerIsNoNewWord() async throws {
    let house = try await open { $0.change("Front door") { told(&$0, .lock, .string("unlocked")) } }
    let door = house.id("Front door")
    house.model.act(door, locked)
    try await eventually("asked") { house.host.acts.count == 1 }
    house.host.tell(door) { told(&$0, .lock, .string("unlocked")) }
    try await Task.sleep(for: .milliseconds(100))
    house.host.ending = .success(.confirmed)
    try await eventually("ended") { !house.look("Front door").isWaiting }
    #expect(house.look("Front door").line == "Unlocked", "an older answer over a newer word")
  }

  @Test func aShortBreakLeavesNoLockLocked() async throws {
    let house = try await open { _ in }
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    for index in house.host.view.parts.indices
    where house.host.view.parts[index].name == "Front door" {
      told(&house.host.view.parts[index], .lock, .string("unlocked"))
    }
    house.host.holdsReads = true
    house.host.link = .live
    try await eventually("asked") { house.host.reads == 2 }
    #expect(house.model.isOld, "not read yet, and shown as now")
    #expect(house.look("Front door").line != "Locked", "the lock")
    house.host.holdsReads = false
  }

  @Test func aSilentLockIsNamed() async throws {
    let house = try await open {
      $0.room("Garden") { $0.part("Back door", .lock, [(.lock, .string("locked"))]) }
      $0.change("Back door") { $0.reach = .noAnswer }
    }
    let sum = try #require(house.model.sum)
    #expect(!sum.short.contains("door locked"), "strip: \(sum.short)")
    #expect(sum.sentence.contains("Back door"), "page: \(sum.sentence)")
  }

  @Test func oneWayOff() async throws {
    let house = try await open {
      $0.change("Coffee machine") { told(&$0, .power, .string("on")) }
      $0.change("Hall light") { $0.class = .guarded }
    }
    let plug = try #require(house.model.part(house.id("Coffee machine")))
    #expect(plug.flip == nil || plug.safer == nil, "plug has both")
    let light = try #require(house.model.part(house.id("Hall light")))
    #expect(light.safer != nil, "a guarded light cannot be turned off")
  }

  /// What the house of the server really says, word for word (`stories.test.ts`), and what the tile makes of it.
  @Test(arguments: [
    ("locked", ["Locking", "Locked"]), ("jammed", ["Locking", "Jammed"]),
    ("silent", ["Locking", "Not known since 15 Jan", "Unlocked"]),
    ("opened", ["Locking", "Locked", "Unlocked"]),
  ])
  func theTileFollowsTheWordsOfTheHouse(name: String, lines: [String]) async throws {
    let story = try Story.named(name)
    let house = Followed(story.view)
    try await house.start()
    let door = story.view.parts[0].id
    house.model.act(door, locked)
    try await eventually("asked") { house.host.acts.count == 1 }
    var seen = [house.look("Front door").line]
    for word in story.words {
      if let now = word.now { house.host.say(.now(now, at: word.at)) }
      if let answer = word.answer { house.host.answer = answer }
      if let read = word.read {
        (house.host.checked, house.host.checkedAt) = (.success(read.part), read.asOf)
        await house.model.check(door)
      }
      try await Task.sleep(for: .milliseconds(30))
      let line = house.look("Front door").line
      if line != seen.last { seen.append(line) }
    }
    #expect(seen == lines)
    #expect(!house.look("Front door").isWaiting)
  }

  /// The reading after a break fails: nothing of before it is of now, and it is tried as long as there is a link.
  @Test func whatCannotBeReadAgainIsOld() async throws {
    let house = try await open { _ in }
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    house.host.failures = 4
    house.host.link = .live
    try await eventually("asked") { house.host.reads == 2 }
    #expect(house.look("Front door").line == "Was locked at 19:10")
    #expect(house.look("Big lamp").line == "On · 62%")
    house.clock.pass(RoomsModel.grace)
    try await eventually("old") { house.look("Big lamp").line == "Was on · 62% at 19:10" }
    #expect(house.model.sum?.short.contains("locked") == false)
    for (reads, pause) in [(3, 1), (4, 1), (5, 5), (6, 5)] {
      try await eventually("a pause") { house.clock.waits.contains(.seconds(pause)) }
      house.clock.pass(.seconds(pause))
      try await eventually("again") { house.host.reads == reads }
    }
    try await eventually("of now") { house.look("Front door").line == "Locked" }
    #expect(house.look("Big lamp").line == "On · 62%")
  }

  /// "Check again" for one thing of an old house reads all of it as well.
  @Test func askingOnceMoreIsSeen() async throws {
    let house = try await open { _ in }
    house.host.failures = 1
    house.host.say(.linked)
    try await eventually("asked") { house.host.reads == 2 }
    #expect(house.look("Front door").line == "Was locked at 19:10")
    house.host.checked = .success(house.host.view.parts.first { $0.name == "Front door" }!)
    await house.model.check(house.id("Front door"))
    #expect(house.look("Front door").line == "Locked")
  }

  /// The words of the server for what went wrong are the ones that are shown.
  @Test func theServersOwnWordsAreKept() async throws {
    let house = try await open { _ in }
    let lamp = house.id("Porch light")
    house.host.answer = HouseActAnswer(
      outcomes: [
        HouseActOutcome(
          part: lamp, result: .refused, at: SampleHouse.evening + 500,
          words: "Porch light is to be left alone.")
      ])
    house.model.tap(lamp)
    try await eventually("said") {
      house.look("Porch light").line == "Porch light is to be left alone."
    }
  }
}
