import Foundation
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

  /// Nothing that needs a signature goes through a program that a bot wrote, so it is not offered (R-537).
  @Test func aProgramOfABotOpensNothing() throws {
    var house = SampleHouse.design()
    house.change("Coffee machine") { $0.class = .guarded }
    let ours = try #require(house.view.parts.first { $0.name == "Coffee machine" })
    #expect(ours.opener != nil && ours.hasChoice)
    house.change("Coffee machine") { $0.built = true }
    let built = try #require(house.view.parts.first { $0.name == "Coffee machine" })
    #expect(built.opener == nil && !built.hasChoice)
  }

  /// What is reached through a description asks for one act of his, and says so until then.
  @Test func whatNobodyHasTriedSaysSo() {
    var house = SampleHouse.design()
    house.change("Big lamp") { $0.untried = true }
    let lamp = house.view.parts.first { $0.name == "Big lamp" }
    #expect(lamp.map { HouseWords.state($0) } == "On · try it")
    house.change("Big lamp") { $0.untried = nil }
    let big = house.view.parts.first { $0.name == "Big lamp" }
    #expect(big.map { HouseWords.state($0) } == "On · 62%")
    house.change("Big lamp") {
      ($0.limits.unsaid, $0.class, $0.untried) = (true, .guarded, true)
    }
    let unsaid = house.view.parts.first { $0.name == "Big lamp" }
    #expect(unsaid.map { HouseWords.state($0) } == "On · say what it moves")
    #expect(unsaid?.flip == nil && unsaid?.safer == nil)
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

  /// A lamp that is reached through the account of its maker needs no home that was named.
  @Test func whatGoesThroughItsMakerIsCountedWithoutAHome() {
    var house = SampleHouse()
    house.room("Hall") { $0.part("Cloud lamp", .light, [(.power, .string("on"))]) }
    house.change { $0.place = .unknown("unknown") }
    #expect(sum(house).sentence == "1 thing is on.")
    #expect(sum(house).short == "1 on")
    house.change("Cloud lamp") { $0.reach = .lost }
    #expect(sum(house).sentence == "Reconnecting to the house")
    #expect(sum(house).short == "Reconnecting")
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
      sum(house).sentence == "The back door does not say how it is. Check it.")
    #expect(sum(house).unknown.map(\.name) == ["Back door"])
  }

  /// The strip has room for one thing: a lock with an empty battery hides no garage door that stands open.
  @Test func whatIsKnownToBeOpenGoesBeforeWhatNobodyKnows() {
    var house = SampleHouse.design()
    house.change("Garage door") {
      $0.state[0].value = .object(["position": .integer(100), "moving": .bool(false)])
    }
    for (reach, page) in [
      (HouseReach.noAnswer, "Front door and 1 other thing do not answer."),
      (.unconfirmed, "The lock did not confirm. Check the door."),
    ] {
      house.change("Front door") { $0.reach = reach }
      #expect(sum(house).short == "5 on · Garage door is open")
      #expect(sum(house).sentence.contains(page), "\(sum(house).sentence)")
    }
    house.change("Garage door") {
      $0.state[0].value = .object(["position": .integer(0), "moving": .bool(false)])
    }
    #expect(sum(house).short == "5 on · check the lock")
  }

  /// "Locked" is the word of the lock. One that this app has not learned yet says nothing here, and is no "off" either.
  @Test func aWordOfALaterServerIsNotKnown() {
    var house = SampleHouse.design()
    house.change("Front door") { $0.state[0].value = .string("unlatched") }
    #expect(sum(house).short == "5 on · check the lock")
    #expect(sum(house).sentence == "The front door does not say how it is. Check it.")
    house = SampleHouse.design()
    house.change("Porch light") { $0.state[0].value = .string("dimming") }
    for name in ["Front door", "Porch light"] {
      house.change("Front door") { $0.state[0].value = .string("unlatched") }
      let part = house.view.parts.first { $0.name == name }!
      let look = TileLook(part, room: nil, doing: nil, note: nil, time: evening)
      #expect(look.look == .unknown && look.symbol == HouseIcon.unknown, "\(name)")
      #expect(look.line == "Not known yet", "\(name)")
      #expect(HouseWords.since(part, evening)?.contains("nlatched") != true)
    }
    let card = TileLook(
      HouseCardPart(
        id: "prt_01JZ0000000000000000000001", name: "Front door", kind: .lock, icon: "lock",
        room: "Hall",
        state: HouseSetting(ability: .lock, value: .string("unlatched")),
        at: SampleHouse.evening, source: .told), time: evening)
    #expect(card.line == "Hall" && card.symbol == HouseIcon.unknown)
  }

  /// A valve, a lamp or a blind that does not know how it is, is not "off" or "closed", and nothing is said to be off
  /// beside it.
  @Test func whatHasNoWordIsNotOff() {
    var house = SampleHouse()
    house.room("Hall") {
      $0.part("Lamp", .light, [(.power, .string("off"))])
      $0.part("Water", .valve, [(.power, .string("off"))])
      $0.part("Front door", .lock, [(.lock, .string("locked"))])
    }
    #expect(sum(house).sentence == "Nothing is on. The front door is locked.")
    house.change("Water") { ($0.state, $0.reach) = ([], .unconfirmed) }
    #expect(sum(house).sentence == "The front door is locked. Water does not say how it is.")
    #expect(sum(house).short == "1 is not known · door locked")
    let water = house.view.parts.first { $0.name == "Water" }!
    let look = TileLook(water, room: nil, doing: nil, note: nil, time: evening)
    #expect(look.look == .unknown && look.line.hasPrefix("Not known since"))
    let asked = TileLook(
      water, room: nil, doing: HouseSetting(ability: .power, value: .string("off")), note: nil,
      time: evening)
    #expect(asked.isWaiting && asked.line == "Turning off")
    house.change("Lamp") { $0.state[0].value = .string("on") }
    #expect(sum(house).short == "1 on · door locked")
    house.change("Front door") { $0.reach = .noAnswer }
    #expect(
      sum(house).sentence
        == "1 thing is on. Front door does not answer. Water does not say how it is.")
  }

  /// What stands open is said before a lock that is locked, and before one that is not.
  @Test func whatIsOpenIsSaidFirst() {
    func cover(_ position: Int64, isMoving: Bool = false) -> [HouseState] {
      [
        HouseState(
          ability: .cover,
          value: .object(["position": .integer(Int64(position)), "moving": .bool(isMoving)]), at: 0,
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

  @Test func namesInTheSentenceAndStripAgreeWithTheServer() throws {
    struct Example: Decodable {
      let name, called: String
      let away: String?
    }
    let file = Story.fixtures.appending(path: "house-names.json")
    let names = try JSONDecoder().decode([Example].self, from: Data(contentsOf: file))
    let maker = try #require(names.first { $0.away != nil })
    var away = SampleHouse()
    away.part("Local", .light, [(.power, .string("off"))])
    away.part(maker.name, .light, [(.power, .string("on"))])
    away.change("Local") { $0.reach = .away }
    away.change(maker.name) { $0.nameBy = .device }
    away.change { $0.place = .away }
    #expect(sum(away).sentence == maker.away)
    for example in names {
      for by in [HousePart.NameBy.device, .owner] {
        var house = SampleHouse()
        house.room("Outside") {
          $0.part(example.name, .garage, [(.cover, .object(["position": .integer(100)]))])
          $0.change(example.name) { $0.nameBy = by }
        }
        let what = by == .device ? example.called : example.name
        #expect(sum(house).sentence == "\(what) is open.")
        #expect(sum(house).short.hasSuffix("\(what) is open"))
        house.change(example.name) { $0.reach = .noAnswer }
        #expect(sum(house).sentence == "\(what) does not answer.")
        #expect(sum(house).short.hasSuffix("\(what) is silent"))
      }
    }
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
    // At its end and still on its way: nobody calls that shut.
    let arrives = JSONValue.object(["position": .integer(0), "moving": .bool(true)])
    #expect(symbol("Garage door", .cover, arrives) == "door.garage.open")
    house.part("Blind", .blind, [(.cover, closed)])
    #expect(symbol("Blind", .cover, closed) == "blinds.horizontal.closed")
    #expect(symbol("Blind", .cover, arrives) == "blinds.horizontal.open")
    let card = HouseCardPart(
      id: "prt_01JZ0000000000000000000001", name: "Gate", kind: .gate, icon: "gate",
      state: HouseSetting(ability: .cover, value: arrives), at: 0, source: .told)
    #expect(HouseIcon.symbol(card) == "door.sliding.left.hand.open")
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

  /// What a card holds of a gate is what the gate told. Its words and its sign say the same.
  @Test(arguments: [
    (0, false, "Was closed at 19:10", "closed"), (100, false, "Was open at 19:10", "open"),
    (40, false, "Was 40% open at 19:10", "open"), (0, true, "Was moving at 19:10", "open"),
  ])
  func aCardOfAGateSaysHowItStood(position: Int, isMoving: Bool, line: String, sign: String) {
    let look = TileLook(
      HouseCardPart(
        id: "prt_01JZ0000000000000000000001", name: "Gate", kind: .gate, icon: "gate",
        state: HouseSetting(
          ability: .cover,
          value: .object(["position": .integer(Int64(position)), "moving": .bool(isMoving)])),
        at: SampleHouse.evening, source: .told), time: evening)
    #expect(look.line == line)
    #expect(look.symbol == "door.sliding.left.hand.\(sign)")
  }
}
