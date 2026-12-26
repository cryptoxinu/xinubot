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

  /// The program that speaks with the things is gone, and nobody knows how the door is (`lost`, from the real house).
  @Test func withoutTheProgramNoDoorIsLocked() async throws {
    let story = try Story.named("lost")
    let house = Followed(story.view)
    try await house.start()
    #expect(house.look("Front door").line == "Locked")
    var seen: [[String]] = []
    for word in story.words {
      house.host.view = try #require(word.view)
      let reads = house.host.reads
      house.host.say(.now(try #require(word.now), at: word.at))
      try await eventually("read") { house.host.reads == reads + 1 && !house.model.isOld }
      try await eventually("shown") { house.model.view == word.view }
      seen.append([
        house.look("Front door").line, house.look("Lamp").line, house.model.shortLine,
        house.model.sentence,
      ])
      #expect(house.model.sentence == word.view?.line)
    }
    let door = "Was locked on 15 Jan"
    let gone = [door, "Was on on 15 Jan", "Reconnecting", "Reconnecting to the house"]
    #expect(
      seen == [
        [door, "On", "1 on", "1 thing is on."], gone, gone,
        ["Locked", "On", "1 on · door locked", "1 thing is on. “Front door” is locked."],
      ])
  }

  /// In a small house nothing is left to sum up when the lock is not known. The old line of the server is no way out.
  @Test func anOldLineOfTheServerIsNotSaid() async throws {
    var sample = SampleHouse()
    sample.room("Hall") { $0.part("Front door", .lock, [(.lock, .string("locked"))]) }
    sample.change { $0.line = "Nothing is on. The front door is locked." }
    let house = Followed(sample)
    try await house.start()
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    #expect(house.look("Front door").line == "Was locked at 19:10")
    #expect(!house.model.sentence.contains("locked"), "\(house.model.sentence)")
  }

  /// A lamp speaks later than the lock. The lock was locked when the lock was heard.
  @Test func eachThingHasItsOwnTime() async throws {
    let house = try await open { _ in }
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    house.host.failures = 100
    house.host.link = .live
    try await eventually("asked") { house.host.reads == 2 }
    let later = SampleHouse.evening + 1_200_000
    house.host.tell(house.id("Porch light"), { told(&$0, .power, .string("on")) }, at: later)
    try await eventually("heard") { house.model.asOf == later }
    #expect(house.look("Front door").line == "Was locked at 19:10")
  }

  /// The clock of the server was put back, so the word that the lock is silent looks like an old one.
  @Test(arguments: [HouseReach.unconfirmed, .noAnswer])
  func anOlderWordOnHowSureItIsAsksAgain(reach: HouseReach) async throws {
    let house = try await open { _ in }
    house.host.tell(
      house.id("Front door"), { $0.reach = reach }, at: SampleHouse.evening - 60_000)
    try await eventually("asked again") { house.look("Front door").line != "Locked" }
    #expect(house.host.reads == 2)
  }

  /// "Closed since" needs a place. Whether it moves says nothing of that.
  @Test func aDoorWithoutAPlaceIsNotClosed() async throws {
    let house = try await open {
      $0.change("Garage door") { told(&$0, .cover, .object(["moving": .bool(false)])) }
    }
    let part = try #require(house.model.part(house.id("Garage door")))
    #expect(house.model.line(of: part) == "Not known yet")
    #expect(HouseWords.since(part, evening) == nil)
  }

  /// No tap ends without a word, also when the server put another one before it or got it too late.
  @Test func aTapThatDoesNotCountSaysSo() async throws {
    let house = try await open { _ in }
    let lamp = house.id("Porch light")
    let words = "Another wish came after it, so this one was not sent."
    house.host.answer = HouseActAnswer(
      outcomes: [
        HouseActOutcome(
          part: lamp, result: .replaced, at: SampleHouse.evening + 500, words: words)
      ])
    house.model.tap(lamp)
    try await eventually("said") { house.look("Porch light").line == words }
    house.host.answer = nil
    house.host.ending = .failure(.refused(.houseTooLate))
    house.model.tap(lamp)
    try await eventually("late") {
      house.look("Porch light").line == "Not sent: it was too late."
    }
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

  /// The link breaks while the house is read. What was heard before that is replayed when the reading is back, and is
  /// no word of now; what was heard after it is.
  @Test(arguments: [false, true]) func aWordKeepsTheAgeItCameWith(isAfter: Bool) throws {
    let view = SampleHouse.design().view
    let door = try #require(view.parts.first { $0.name == "Front door" })
    let word = HousePartNow(
      id: door.id, reach: .ok, since: SampleHouse.evening,
      state: [
        HouseState(
          ability: .lock, value: .string("unlocked"), at: SampleHouse.evening + 1000, source: .told)
      ], asked: nil)
    var told = HouseTold()
    told.take(view, age: told.age)
    let asked = told.age
    told.asks()
    if !isAfter { _ = told.take(word, at: SampleHouse.evening + 1000) }
    told.breaks()
    told.doubts()
    if isAfter { _ = told.take(word, at: SampleHouse.evening + 1000) }
    var late = view
    late.asOf = SampleHouse.evening + 500
    told.take(late, age: asked)
    #expect(told.part(door.id)?.told(.lock) == .string("unlocked"))
    #expect(told.isOfNow(door.id) == isAfter)
    let shown = told.shown(isLong: true)?.parts.first { $0.id == door.id }
    #expect(shown?.reach == (isAfter ? .ok : .lost))
  }

  /// Another device asked for something, and then the way to the house was gone. Nobody knows whether it is still under
  /// way, so no ring turns for it.
  @Test func whatOthersAskedForIsNotOnItsWayForEver() async throws {
    var sample = SampleHouse.design()
    sample.change("Big lamp") { $0.asked = HouseSetting(ability: .power, value: .string("off")) }
    let was = "Was on · 62% at 19:10"

    let kept = Followed(sample, link: .hostSilent(.now))
    kept.host.kept = sample.view
    try await kept.start()
    try await eventually("known") { kept.model.isKnown }
    #expect(kept.look("Big lamp").line == was)
    #expect(!kept.look("Big lamp").isWaiting)

    let house = Followed(sample)
    try await house.start()
    #expect(house.look("Big lamp").line == "Turning off")
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    #expect(house.look("Big lamp").isWaiting, "a short break is not worth a word")
    house.clock.pass(RoomsModel.grace)
    try await eventually("old") { house.look("Big lamp").line == was }
    #expect(!house.look("Big lamp").isWaiting)
  }

  /// "21.5° now" is said of now alone.
  @Test func anOldTemperatureIsNotCalledNow() async throws {
    let house = try await open { _ in }
    func under() throws -> String? {
      let part = try #require(house.model.part(house.id("Heating")))
      return PartView(model: house.model, part: part).under
    }
    #expect(try under()?.hasSuffix(" now") == true)
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    house.clock.pass(RoomsModel.grace)
    try await eventually("old") { house.model.isStale }
    #expect(try under()?.hasSuffix(" now") != true)
  }
}
