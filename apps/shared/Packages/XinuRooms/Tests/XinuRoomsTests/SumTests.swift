import Testing
import XinuProtocol

@testable import XinuRooms

/// The house of `smart-home.html`: every number on the page, on Home and in the sentence is the same one.
@MainActor @Suite struct SumTests {
  private func sum(_ house: SampleHouse) -> HouseSum {
    HouseSum(parts: house.view.parts, place: house.view.place, line: house.view.line)
  }

  @Test func theCountsOfTheDesignAgree() async throws {
    let house = Followed(.design())
    try await house.start()
    let model = house.model
    #expect(
      model.sentence == "5 things are on. The front door is locked. Desk lamp does not answer.")
    #expect(model.sum?.short == "5 on · door locked")
    #expect(model.rooms.map { HouseSum.on($0.parts) } == [1, 3, 1, 0, 0, 0])
    let looks = model.rooms.flatMap(\.parts).map { model.look(of: $0) }
    #expect(looks.count(where: { $0.look == .on }) == 5)
    #expect(looks.count(where: { $0.look == .silent }) == 1)
    #expect(model.countLine == "13 things in 6 rooms")
    #expect(model.often.map(\.name) == ["Hall light", "Big lamp", "Shelf strip", "Speaker"])
  }

  @Test func theTilesReadAsTheDesign() async throws {
    let house = Followed(.design())
    try await house.start()
    let lines = Dictionary(
      uniqueKeysWithValues: house.host.view.parts.map { ($0.name, house.look($0.name).line) })
    #expect(
      lines == [
        "Hall light": "On · 80%", "Front door": "Locked", "Big lamp": "On · 62%",
        "Shelf strip": "On · 40%", "Speaker": "Off", "Fish tank": "On · leave alone",
        "Counter lights": "On · 100%", "Coffee machine": "Off", "Bedside lamp": "Off",
        "Heating": "21.5° · set to 21°", "Desk lamp": "No answer since 14:02",
        "Porch light": "Off", "Garage door": "Closed",
      ])
    #expect(house.look("Big lamp").spoken == "Big lamp. On, 62 percent. Living room")
  }

  /// Nothing sees who stands under the door, so nobody is offered to close it. A gate that knows can be closed.
  @Test func whatOnlyTellsHasNoControl() {
    var house = SampleHouse.design()
    house.change("Garage door") {
      $0.state[0].value = .object(["position": .integer(100), "moving": .bool(false)])
    }
    let door = house.view.parts.first { $0.kind == .garage }
    #expect(door?.safer == nil && door?.flip == nil)
    house.change("Garage door") { $0.limits.tellsOnly = nil }
    #expect(house.view.parts.first { $0.kind == .garage }?.safer?.words == "Close")
  }

  @Test func theTemperatureStandsThereOnlyWhenNothingIsWrong() {
    var house = SampleHouse.design()
    house.change("Desk lamp") { $0.reach = .ok }
    #expect(
      sum(house).sentence == "5 things are on. The front door is locked. 21.5° inside.")
    house.change("Desk lamp") { $0.reach = .noAnswer }
    house.change("Big lamp") { $0.reach = .noAnswer }
    // A lamp that is silent is not counted as on, whatever it said last.
    #expect(
      sum(house).sentence
        == "4 things are on. The front door is locked. 2 things do not answer.")
  }

  @Test func oneRoomDoesNotSpeakForAll() {
    #expect(
      sum(.large()).sentence == "20 things are on. Window is open. 17.6° to 23.1° inside.")
  }

  @Test func theServerAwayFromHomeIsSaidOnce() {
    var house = SampleHouse.design()
    house.change { view in
      view.place = .away
      for index in view.parts.indices where view.parts[index].name != "Heating" {
        view.parts[index].reach = .away
      }
    }
    #expect(sum(house).sentence == "The server is not at home. Heating still answers.")
    #expect(sum(house).short == "Server not at home")
  }

  @Test func whileNobodyKnowsNothingIsCounted() {
    var house = SampleHouse.design()
    house.change { view in for index in view.parts.indices { view.parts[index].reach = .away } }
    #expect(sum(house).sentence == "Reconnecting to the house")
    house.change { $0.place = .unknown("unknown") }
    #expect(sum(house).sentence == "Reconnecting to the house")
  }

  @Test func anEmptyHouseSaysWhatTheServerSays() {
    var house = SampleHouse()
    house.change { $0.line = "No devices yet. Put one in pairing mode, or tell me what you have." }
    #expect(sum(house).sentence.hasPrefix("No devices yet."))
  }

  /// One word for all of the doors only when all of them say it.
  @Test func eachDoorThatIsSilentIsNamed() {
    var house = SampleHouse.design()
    house.room("Garden") {
      $0.part("Back door", .lock, [(.lock, .string("locked"))])
      $0.part("Gate", .gate, [(.cover, .object(["position": .integer(0)]))])
    }
    #expect(sum(house).short == "5 on · doors locked")
    house.change("Back door") { $0.reach = .noAnswer }
    #expect(sum(house).short == "5 on · Back door is silent")
    #expect(
      sum(house).sentence
        == "5 things are on. Back door and 1 other thing do not answer.")
    house.change("Gate") { $0.reach = .noAnswer }
    #expect(sum(house).short == "5 on · 2 doors are silent")
    #expect(sum(house).sentence.hasSuffix("Back door, Gate and 1 other thing do not answer."))
    // One that did not confirm comes first, and hides none of the others.
    house.change("Front door") { $0.reach = .unconfirmed }
    #expect(sum(house).short == "5 on · check the lock")
    #expect(
      sum(house).sentence
        == "The front door did not confirm. Check it. Back door, Gate and 1 other thing do not answer."
    )
  }

  /// A lock that never said how it is stops the word for all of them, and is named.
  @Test func aLockWithoutAWordIsNotKnown() {
    var house = SampleHouse.design()
    house.room("Garden") { $0.part("Back door", .lock, []) }
    #expect(sum(house).short == "5 on · check the lock")
    #expect(
      sum(house).sentence.hasPrefix("The back door does not say how it is. Check it."))
    #expect(sum(house).unknown.map(\.name) == ["Back door"])
  }

  /// What stands open is said before a lock that is locked, and before one that is not.
  @Test func whatIsOpenIsSaidFirst() {
    func cover(_ position: Int64, isMoving: Bool = false) -> [HouseState] {
      [
        HouseState(
          ability: .cover,
          value: .object(["position": .integer(position), "moving": .bool(isMoving)]), at: 0,
          source: .told)
      ]
    }
    var house = SampleHouse.design()
    house.change("Desk lamp") { $0.reach = .ok }
    house.change("Garage door") { $0.state = cover(100) }
    #expect(sum(house).short == "5 on · Garage door is open")
    #expect(sum(house).sentence == "5 things are on. The garage door is open. 21.5° inside.")
    house.change("Garage door") { $0.state = cover(40, isMoving: true) }
    #expect(sum(house).short == "5 on · Garage door is moving")
    house.change("Front door") { $0.state[0].value = .string("unlocked") }
    house.change("Garage door") { $0.state = cover(100) }
    #expect(sum(house).short == "5 on · Garage door is open")
    #expect(
      sum(house).sentence
        == "5 things are on. The garage door is open. The front door is unlocked.")
    house.room("Garden") {
      $0.part("Window", .sensor, [(.sensor, .object(["contact": .bool(false)]))])
    }
    #expect(sum(house).short == "5 on · 2 things are open")
    house.change("Garage door") { $0.state = cover(0) }
    house.change("Window") { $0.state[0].value = .object(["contact": .bool(true)]) }
    #expect(sum(house).short == "5 on · door unlocked")
    house.change("Front door") { $0.state[0].value = .string("locked") }
    #expect(sum(house).short == "5 on · door locked")
  }

  @Test func whatPlaysOrCleansIsOnEverywhere() {
    var house = SampleHouse.design()
    house.room("Attic") {
      $0.part("Radio", .speaker, [(.media, .object(["play": .string("playing")]))])
      $0.part("Vacuum", .vacuum, [(.vacuum, .string("cleaning"))])
    }
    #expect(sum(house).sentence.hasPrefix("7 things are on."))
    #expect(sum(house).short.hasPrefix("7 on"))
  }

  /// A lamp can call itself "The house is safe". In a sentence of ours it is marked as its own word.
  @Test func aNameOfTheMakerIsNoWordOfOurs() {
    var house = SampleHouse.design()
    house.change("Desk lamp") { ($0.name, $0.nameBy) = ("All doors are locked", .device) }
    #expect(sum(house).sentence.hasSuffix("“All doors are locked” does not answer."))
  }

  /// Closed is drawn for what says that it is closed.
  @Test func noSignOfACloseDoorWithoutItsWord() {
    var house = SampleHouse.design()
    func symbol(_ name: String, _ ability: HouseAbility, _ value: JSONValue?) -> String {
      house.change(name) { part in
        part.state =
          value.map { [HouseState(ability: ability, value: $0, at: 0, source: .told)] } ?? []
      }
      return HouseIcon.symbol(house.view.parts.first { $0.name == name }!)
    }
    #expect(symbol("Front door", .lock, .string("locked")) == "lock")
    #expect(symbol("Front door", .lock, .string("unlocked")) == "lock.open")
    #expect(symbol("Front door", .lock, .string("jammed")) == HouseIcon.unknown)
    #expect(symbol("Front door", .lock, nil) == HouseIcon.unknown)
    let closed = JSONValue.object(["position": .integer(0)])
    #expect(symbol("Garage door", .cover, closed) == "door.garage.closed")
    #expect(symbol("Garage door", .cover, nil) == HouseIcon.unknown)
  }

  /// A card is a record. What it names is drawn as it is now, or with the time of the card when it is gone.
  @Test func aCardSaysWhenItWasSo() {
    func look(_ word: String, _ source: HouseCardPart.Source) -> TileLook {
      TileLook(
        HouseCardPart(
          id: "prt_01JZ0000000000000000000001", name: "Front door", kind: .lock, icon: "lock",
          state: HouseSetting(ability: .lock, value: .string(word)), at: SampleHouse.evening,
          source: source), time: evening)
    }
    #expect(look("unlocked", .told).line == "Was unlocked at 19:10")
    #expect(look("unlocked", .told).symbol == "lock.open")
    #expect(look("locked", .assumed).line == "Locking")
    #expect(look("locked", .assumed).symbol == HouseIcon.unknown)
    #expect(look("locked", .told).look == .off)
  }

  /// One way off for each thing, and none for what heats would be the worst of all.
  @Test func eachThingHasOneWayOff() throws {
    var house = SampleHouse.design()
    house.change("Heating") { part in
      part.abilities.append(.mode)
      part.state.append(HouseState(ability: .mode, value: .string("heat"), at: 0, source: .told))
      part.limits.modes = ["off", "heat"]
    }
    house.change("Hall light") { $0.class = .guarded }
    house.change("Fish tank") { $0.class = .guarded }
    for name in ["Heating", "Hall light", "Fish tank"] {
      let part = try #require(house.view.parts.first { $0.name == name })
      #expect(part.safer?.words == "Turn off", "\(name)")
      #expect(part.flip == nil, "\(name)")
    }
    for part in house.view.parts where !part.isGuarded && part.kind != .thermostat {
      #expect(part.safer == nil, "\(part.name)")
    }
  }

  @Test func whatIsLeftAloneIsNotOneTapAway() async throws {
    var house = SampleHouse.design()
    house.change("Big lamp") { $0.leaveAlone = true }
    let model = RoomsModel(host: StandInHouse(house.view))
    model.show(house.view)
    #expect(
      model.often.map(\.name) == ["Hall light", "Shelf strip", "Speaker", "Counter lights"])
  }

  /// What he uses most comes first. What the house names and a tap must not switch stays out.
  @Test func theStripBeginsWithWhatHeUses() {
    var house = SampleHouse.design()
    house.change { view in
      view.often = ["Front door", "Speaker", "Fish tank", "Bedside lamp"].map { name in
        view.parts.first { $0.name == name }!.id
      }
    }
    let model = RoomsModel(host: StandInHouse(house.view))
    model.show(house.view)
    #expect(model.often.map(\.name) == ["Speaker", "Bedside lamp", "Hall light", "Big lamp"])
  }

  /// "Undo" says what it goes back to where nobody has looked at it lately.
  @Test func undoSaysWhatAnOldValueWas() {
    let house = SampleHouse.design()
    let parts = ["Big lamp", "Shelf strip", "Hall light", "Speaker"].map { name in
      let part = house.view.parts.first { $0.name == name }!
      return HouseCardPart(id: part.id, name: name, kind: part.kind, icon: part.icon)
    }
    func before(_ index: Int, _ ability: HouseAbility, _ value: JSONValue, at: Millis?)
      -> HouseBefore
    { HouseBefore(part: parts[index].id, ability: ability, value: value, at: at) }
    func old(_ before: [HouseBefore]) -> String? {
      HouseUndo(until: 0, before: before).old(of: parts, time: evening)
    }
    let at = SampleHouse.evening
    let lead = "Undo goes back to what was last heard"
    #expect(old([before(0, .power, .string("off"), at: nil)]) == nil)
    #expect(
      old([before(0, .power, .string("off"), at: at), before(0, .level, .integer(62), at: at)])
        == "\(lead): Big lamp off, at 19:10.")
    #expect(
      old([
        before(0, .power, .string("on"), at: at), before(0, .level, .integer(62), at: at),
        before(1, .power, .string("on"), at: at), before(2, .power, .string("on"), at: nil),
      ]) == "\(lead): Big lamp 62%, at 19:10; Shelf strip on, at 19:10.")
    #expect(
      old((0..<4).map { before($0, .power, .string("on"), at: at) }) == "\(lead) of 4 things.")
  }

  @Test func theDayOfASilenceIsSaid() {
    let day = 86_400_000
    #expect(evening.words(SampleHouse.evening - day) == "yesterday")
    #expect(evening.at(SampleHouse.evening - 3 * day) == "on Monday")
    #expect(evening.words(SampleHouse.evening - 40 * day) == "16 Jan")
  }
}
