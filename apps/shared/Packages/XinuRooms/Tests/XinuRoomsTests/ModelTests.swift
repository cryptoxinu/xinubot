import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// A tile says what a device has told, and never what somebody hopes.
@MainActor @Suite struct ModelTests {
  private func open(
    _ house: SampleHouse = .design(), link: LinkState = .live
  ) async throws -> Followed {
    let followed = Followed(house, link: link)
    try await followed.start()
    return followed
  }

  private func told(_ part: inout HousePart, _ ability: HouseAbility, _ value: JSONValue) {
    part.state.removeAll { $0.ability == ability }
    part.state.append(
      HouseState(ability: ability, value: value, at: SampleHouse.evening + 900, source: .told))
  }

  @Test func aTapIsOnItsWayUntilTheDeviceSaysSo() async throws {
    let house = try await open()
    let lamp = house.id("Bedside lamp")
    house.model.tap(lamp)
    #expect(house.look("Bedside lamp").line == "Turning on")
    #expect(house.look("Bedside lamp").isWaiting)
    #expect(house.look("Bedside lamp").look == .off)
    #expect(house.model.sum?.sentence.hasPrefix("5 things are on.") == true)
    try await eventually("it was asked") { house.host.acts.count == 1 }
    #expect(house.host.acts[0].setting == HouseSetting(ability: .power, value: .string("on")))
    house.host.ending = .success(.confirmed)
    try await eventually("it is on") { house.look("Bedside lamp").line == "On · 100%" }
    #expect(!house.look("Bedside lamp").isWaiting)
    #expect(house.model.sum?.sentence.hasPrefix("6 things are on.") == true)
  }

  @Test func theStreamCanBeFasterThanTheAnswer() async throws {
    let house = try await open()
    let lamp = house.id("Bedside lamp")
    house.model.tap(lamp)
    house.host.tell(lamp) { told(&$0, .power, .string("on")) }
    try await eventually("it is on") { house.look("Bedside lamp").line == "On · 100%" }
    // The answer that comes later changes nothing any more.
    house.host.ending = .success(.noAnswer)
    try await Task.sleep(for: .milliseconds(20))
    #expect(house.look("Bedside lamp").line == "On · 100%")
  }

  /// The server says itself that a value is only assumed. That is no "on" either.
  @Test func whatIsAssumedIsNotShownAsSo() async throws {
    let house = try await open()
    let lamp = house.id("Big lamp")
    house.host.tell(lamp) { part in
      part.state = part.state.map {
        $0.ability == .power
          ? HouseState(ability: .power, value: .string("off"), at: $0.at, source: .assumed) : $0
      }
    }
    try await eventually("on its way") { house.look("Big lamp").isWaiting }
    #expect(house.look("Big lamp").line == "Turning off")
    #expect(house.look("Big lamp").look == .on)
    #expect(house.model.sum?.sentence.hasPrefix("5 things are on.") == true)
    house.host.tell(lamp) { told(&$0, .power, .string("off")) }
    try await eventually("off") { house.look("Big lamp").line == "Off" }
  }

  @Test func whatDidNotAnswerGoesBack() async throws {
    let house = try await open()
    house.host.ending = .success(.noAnswer)
    house.model.tap(house.id("Porch light"))
    try await eventually("back") { house.look("Porch light").line == "Did not answer" }
    #expect(house.look("Porch light").look == .off)
    #expect(!house.look("Porch light").isWaiting)
    // Somebody at the switch: the device speaks again.
    house.host.tell(house.id("Porch light")) { told(&$0, .power, .string("on")) }
    try await eventually("on") { house.look("Porch light").line == "On · 100%" }
  }

  @Test func aRingNeverTurnsForEver() async throws {
    let house = try await open()
    house.model.tap(house.id("Porch light"))
    #expect(house.look("Porch light").isWaiting)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.answerEnd) }
    house.clock.pass(RoomsModel.answerEnd)
    try await eventually("ended") {
      house.look("Porch light").line == "Not known whether it was done."
    }
    // The words stay for a while, also when the house was read again, and then the tile says how the lamp is.
    try await eventually("read again") { house.host.reads == 2 }
    #expect(house.look("Porch light").line == "Not known whether it was done.")
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.noteEnd) }
    house.clock.pass(RoomsModel.noteEnd)
    try await eventually("gone") { house.look("Porch light").line == "Off" }
  }

  @Test func aLockMovesUntilTheStreamSaysThatItIsLocked() async throws {
    var sample = SampleHouse.design()
    sample.change("Front door") { told(&$0, .lock, .string("unlocked")) }
    let house = try await open(sample)
    let door = house.id("Front door")
    house.host.ending = .success(.init(rawValue: "sent"))
    house.model.act(door, HouseSetting(ability: .lock, value: .string("locked")))
    try await eventually("a longer wait") { house.clock.waits.contains(RoomsModel.moveEnd) }
    #expect(house.look("Front door").line == "Locking")
    #expect(house.model.sum?.sentence.contains("The front door is unlocked.") == true)
    house.host.tell(door) { told(&$0, .lock, .string("locked")) }
    try await eventually("locked") { house.look("Front door").line == "Locked" }
  }

  /// Another phone asked. Of a lock the server says so beside its state, which stays the lock's own last word.
  @Test func whatIsAskedOfALockIsNoWordOfTheLock() async throws {
    var sample = SampleHouse.design()
    sample.change("Front door") { told(&$0, .lock, .string("unlocked")) }
    let house = try await open(sample)
    let door = house.id("Front door")
    let locked = HouseSetting(ability: .lock, value: .string("locked"))
    house.host.tell(door) { $0.asked = locked }
    try await eventually("on its way") { house.look("Front door").line == "Locking" }
    #expect(house.look("Front door").isWaiting)
    #expect(house.model.sum?.sentence.contains("The front door is unlocked.") == true)
    house.host.tell(door) { $0.asked = nil }
    try await eventually("said") { house.look("Front door").line == "Did not confirm" }
    #expect(!house.look("Front door").isWaiting)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.noteEnd) }
    house.clock.pass(RoomsModel.noteEnd)
    try await eventually("as it was") { house.look("Front door").line == "Unlocked" }
  }

  /// It tried and it is stuck. The ring ends with the lock's own word, whichever way that comes.
  @Test(arguments: ["sent", "failed"])
  func aLockThatJamsSaysSo(result: String) async throws {
    var sample = SampleHouse.design()
    sample.change("Front door") { told(&$0, .lock, .string("unlocked")) }
    let house = try await open(sample)
    let door = house.id("Front door")
    let locked = HouseSetting(ability: .lock, value: .string("locked"))
    house.model.act(door, locked)
    house.host.tell(door) { $0.asked = locked }
    house.host.ending = .success(.init(rawValue: result))
    if result == "sent" {
      try await eventually("a longer wait") { house.clock.waits.contains(RoomsModel.moveEnd) }
    }
    house.host.tell(door) {
      told(&$0, .lock, .string("jammed"))
      $0.asked = nil
    }
    try await eventually("stuck") { house.look("Front door").line == "Jammed" }
    #expect(!house.look("Front door").isWaiting)
  }

  @Test func aTapNeverMovesALock() async throws {
    let house = try await open()
    house.host.ending = .success(.confirmed)
    for name in ["Front door", "Garage door", "Heating"] {
      house.model.opened = nil
      house.model.tap(house.id(name))
      #expect(house.model.opened == house.id(name))
    }
    try await Task.sleep(for: .milliseconds(20))
    #expect(house.host.acts.isEmpty)
  }

  private func front(_ house: Followed) throws -> (part: HousePart, opener: HousePart.Act) {
    let part = try #require(house.model.part(house.id("Front door")))
    return (part, try #require(part.opener))
  }

  /// It says "Unlocking" when it was signed and not before, and "Unlocked" when the lock says so.
  @Test func anUnlockWaitsForTheFaceAndThenForTheLock() async throws {
    let house = try await open()
    let (part, opener) = try front(house)
    #expect(opener.words == "Unlock")
    house.host.signs = nil
    house.model.open(part, opener)
    #expect(house.model.signing == part.id)
    #expect(house.look("Front door").line == "Locked")
    // A second press while the face is asked changes nothing.
    house.model.open(part, opener)
    house.host.signs = true
    try await eventually("on its way") { house.look("Front door").line == "Unlocking" }
    #expect(house.model.signing == nil && house.look("Front door").isWaiting)
    #expect(house.host.opened.count == 1)
    #expect(house.host.opened.first?.name == "Front door")
    #expect(house.host.opened.first?.reason == "Unlock Front door")
    house.host.ending = .success(.confirmed)
    try await eventually("unlocked") { house.look("Front door").line == "Unlocked" }
    #expect(house.host.acts.isEmpty, "never by an act that is not signed")
  }

  @Test func whoClosesTheFaceHasUnlockedNothing() async throws {
    let house = try await open()
    let (part, opener) = try front(house)
    house.host.signs = false
    house.model.open(part, opener)
    try await eventually("closed") { house.model.signing == nil }
    #expect(house.look("Front door").line == "Locked" && !house.look("Front door").isWaiting)
    #expect(house.host.opened.isEmpty)
    house.host.canApprove = false
    house.model.open(part, opener)
    #expect(house.model.signing == nil)
    #expect(house.look("Front door").line == HouseWords.cannotSign)
    house.host.link = .hostSilent(.now)
    house.model.open(part, opener)
    #expect(house.look("Front door").line == "Not sent: no way to the server.")
  }

  /// "Never" is about what comes of itself. The owner's own order still goes, with one signature (R-709).
  @Test func neverLeavesTheOwnersOrder() async throws {
    let (door, _) = try front(try await open())
    let never = HouseWords.means(.never, door)
    #expect(never.hasPrefix("No bot and no routine can unlock it by itself."))
    #expect(never.hasSuffix("When you ask for it, you sign that one time."))
  }

  /// Less than before is a tap, and more is signed.
  @Test func moreIsSignedAndLessIsATap() async throws {
    let house = try await open()
    var signed: [OwnerHouseChoice] = []
    house.model.signs = { if case .houseChoice(let body) = $0 { signed.append(body) } }
    var (door, _) = try front(house)
    house.model.choose(door, .ask)
    #expect(signed.isEmpty, "it is so already")
    house.model.choose(door, .always)
    #expect(signed.last?.choice == .always && signed.last?.name == "Front door")
    house.model.choose(door, .never)
    try await eventually("a tap") { house.host.changes.count == 1 }
    door.choice = .never
    house.model.choose(door, .ask)
    #expect(signed.count == 2 && signed.last?.choice == .ask)
    door.choice = .always
    house.model.choose(door, .ask)
    try await eventually("a tap") { house.host.changes.count == 2 }

    let heating = try #require(house.model.part(house.id("Heating")))
    #expect(heating.targets == 160...250)
    house.model.keep(heating, between: 170...250)
    try await eventually("narrower") { house.host.changes.count == 3 }
    house.model.keep(heating, between: 170...280)
    #expect(signed.count == 3 && signed.last?.min == 170 && signed.last?.max == 280)
    #expect(signed.last?.choice == nil)
  }

  /// What a card opened stands under the tile of that card, and what the page opens next under a tile of the page.
  @Test func anOpenedThingBelongsToTheTileThatOpenedIt() async throws {
    let house = try await open()
    house.model.open(house.id("Big lamp"), on: "card")
    #expect(house.model.opened == house.id("Big lamp") && house.model.openedOn == "card")
    house.model.tap(house.id("Front door"))
    #expect(house.model.opened == house.id("Front door") && house.model.openedOn == nil)
  }

  /// "Not known": the mark, no padlock and no ring, whatever is on its way.
  @Test func aLockThatDidNotConfirmIsNotKnown() async throws {
    var sample = SampleHouse.design()
    sample.change("Front door") {
      $0.reach = .unconfirmed
      $0.since = SampleHouse.evening
    }
    let house = try await open(sample)
    let look = house.look("Front door")
    #expect(look.look == .unknown)
    #expect(look.symbol == "exclamationmark.triangle")
    #expect(look.line == "Not known since 19:10")
    #expect(!look.isWaiting)
    #expect(house.model.sentence == "The lock did not confirm. Check the door.")
    var part = sample.view.parts.first { $0.name == "Front door" }!
    part.reach = .ok
    house.host.checked = .success(part)
    await house.model.check(house.id("Front door"))
    #expect(house.look("Front door").line == "Locked")
  }

  @Test func aSilentThingIsNotAsked() async throws {
    let house = try await open()
    house.host.ending = .success(.confirmed)
    #expect(house.look("Desk lamp").line == "No answer since 14:02")
    house.model.tap(house.id("Desk lamp"))
    #expect(house.look("Desk lamp").line == "Desk lamp did not answer.")
    try await Task.sleep(for: .milliseconds(20))
    #expect(house.host.acts.isEmpty)
  }

  @Test func withNoWayToTheServerATapSaysSoAndDoesNothing() async throws {
    let house = try await open()
    house.host.ending = .success(.confirmed)
    house.host.link = .hostSilent(.now)
    house.model.tap(house.id("Porch light"))
    #expect(house.look("Porch light").line == "Not sent: no way to the server.")
    #expect(house.look("Porch light").look == .off)
    try await Task.sleep(for: .milliseconds(20))
    #expect(house.host.acts.isEmpty)
  }

  @Test func whatIsOldIsShownAsItWas() async throws {
    let house = try await open()
    house.host.link = .hostSilent(.now)
    try await eventually("a wait") { house.clock.waits.contains(RoomsModel.grace) }
    // A short break of the link changes nothing, but for what somebody goes to bed on.
    #expect(house.look("Big lamp").line == "On · 62%")
    #expect(house.look("Front door").line == "Was locked at 19:10")
    house.clock.pass(RoomsModel.grace)
    try await eventually("old") { house.model.isStale }
    #expect(house.look("Big lamp").line == "Was on · 62% at 19:10")
    // What was set and what is left alone were not of that minute.
    #expect(house.look("Heating").line == "Was 21.5° at 19:10")
    #expect(house.look("Fish tank").line == "Was on at 19:10")
    #expect(house.look("Big lamp").look == .silent)
    #expect(house.model.sentence == "No way to the server. This is how it was at 19:10.")
    // Back again: it is read anew, and what changed meanwhile is right.
    for index in house.host.view.parts.indices
    where house.host.view.parts[index].name == "Big lamp" {
      told(&house.host.view.parts[index], .power, .string("off"))
    }
    house.host.link = .live
    house.host.say(.linked)
    try await eventually("read again") { !house.model.isStale }
    #expect(house.look("Big lamp").line == "Off")
  }

  /// The line is dead and has not said so. A ping that is late is enough to ask, and without an answer it "was" so.
  @Test func aLineThatMayBeDeadIsAsked() async throws {
    let house = try await open()
    house.host.say(.doubtful)
    try await Task.sleep(for: .milliseconds(30))
    #expect(house.host.reads == 1, "read a moment ago")
    house.watch.now += 16
    house.host.holdsReads = true
    house.host.say(.doubtful)
    try await eventually("asked") { house.host.reads == 2 }
    house.host.say(.doubtful)
    try await eventually("a wait") { house.clock.waits == [RoomsModel.grace] }
    #expect(house.look("Front door").line == "Locked")
    house.clock.pass(RoomsModel.grace)
    try await eventually("old") { house.look("Front door").line == "Was locked at 19:10" }
    #expect(house.look("Big lamp").line == "Was on · 62% at 19:10")
    house.host.holdsReads = false
    try await eventually("of now") { house.look("Front door").line == "Locked" }
    #expect(house.host.reads == 2)
  }

  /// What the stream says while the house is being read may be newer than the answer.
  @Test func nothingIsLostWhileTheHouseIsRead() async throws {
    let house = try await open()
    house.host.holdsReads = true
    house.host.say(.changed)
    try await eventually("asked again") { house.host.reads == 2 }
    house.host.tell(house.id("Porch light")) { told(&$0, .power, .string("on")) }
    try await eventually("on") { house.look("Porch light").look == .on }
    house.host.holdsReads = false
    try await Task.sleep(for: .milliseconds(30))
    #expect(house.look("Porch light").look == .on)
  }

  @Test func oneChangeIsOneReadAndManyAreNoMoreThanTwo() async throws {
    let house = try await open()
    #expect(house.host.reads == 1)
    house.host.holdsReads = true
    for _ in 0..<20 { house.host.say(.changed) }
    try await eventually("reading") { house.host.reads == 2 }
    // What comes after the twenty is seen, so all of them were heard.
    house.host.tell(house.id("Porch light")) { told(&$0, .power, .string("on")) }
    try await eventually("heard") { house.look("Porch light").look == .on }
    house.host.holdsReads = false
    try await eventually("once more") { house.host.reads == 3 }
    try await Task.sleep(for: .milliseconds(30))
    #expect(house.host.reads == 3)
  }

  @Test func theLastHouseIsThereBeforeTheFirstAnswer() async throws {
    let house = Followed(.design(), link: .connecting)
    house.host.kept = SampleHouse.design().view
    try await house.start()
    try await eventually("kept") { house.model.hasDevices }
    #expect(house.model.isOld)
    #expect(house.look("Big lamp").look == .silent)
  }

  @Test func aSecondTapTakesTheFirstOneBack() async throws {
    let house = try await open()
    let lamp = house.id("Porch light")
    house.model.tap(lamp)
    house.model.tap(lamp)
    try await eventually("asked twice") { house.host.acts.count == 2 }
    #expect(house.host.acts.map(\.setting.value) == [.string("on"), .string("off")])
    #expect(house.look("Porch light").line == "Turning off")
  }

  /// The button of the page says "Turn on" until the lamp has said that it is on, and does that each time.
  @Test func aButtonDoesWhatStandsOnIt() async throws {
    let house = try await open()
    for _ in 1...2 {
      let part = try #require(house.model.part(house.id("Porch light")))
      let flip = try #require(PartView(model: house.model, part: part).flip)
      #expect(flip.words == "Turn on")
      flip.act()
    }
    try await eventually("asked twice") { house.host.acts.count == 2 }
    #expect(house.host.acts.map(\.setting.value) == [.string("on"), .string("on")])
  }

  /// The app was locked while the house could not be read. Nothing reads on, and nothing keeps it.
  @Test func aHouseThatIsNotFollowedIsLetGo() async throws {
    let host = StandInHouse(SampleHouse.design().view)
    host.failures = 100
    let clock = HeldClock()
    weak var kept: RoomsModel?
    do {
      let model = RoomsModel(host: host, clock: clock)
      kept = model
      let following = Task { await model.follow() }
      try await eventually("a pause") { clock.waits.contains(.seconds(1)) }
      following.cancel()
      await following.value
    }
    try await eventually("let go") { kept == nil }
    #expect(host.reads == 1)
    #expect(clock.waits.isEmpty)
  }

  /// And whoever waited for the house, or for a way to it, is told that nothing comes.
  @Test func nobodyWaitsForAHouseThatIsNotFollowed() async throws {
    let house = try await open()
    house.host.failures = 100
    house.host.say(.changed)
    try await eventually("a pause") { house.clock.waits.contains(.seconds(1)) }
    house.host.link = .hostSilent(.now)
    try await eventually("a break") { house.model.isOld }
    let said = Said()
    Task.immediate { [model = house.model] in
      await model.readAgain()
      said.isTried = true
    }
    Task.immediate { [model = house.model] in said.hasWay = await model.hasWay() }
    #expect(!said.isTried && said.hasWay == nil)
    house.stop()
    try await eventually("told") { said.isTried && said.hasWay == false }
    #expect(house.look("Front door").line == "Was locked at 19:10")
  }

  private final class Said {
    var isTried = false
    var hasWay: Bool?
  }
}
