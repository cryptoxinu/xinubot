import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// A house elsewhere, in which another Mac of the owner stands: its things stand under its name (L92g, R-683).
@MainActor @Suite("house.elsewhere") struct HousesTests {
  private func open(
    _ change: (inout HouseView) -> Void = { _ in }
  ) -> (host: StandInHouse, rooms: RoomsModel) {
    var sample = SampleHouse.two()
    sample.change(change)
    let host = StandInHouse(sample.view)
    let rooms = RoomsModel(
      host: host, calendar: greenwich, now: { SampleHouse.now })
    rooms.show(sample.view)
    return (host, rooms)
  }

  @Test func anAwayLockOffersBothOrdersWithoutSigningTheOldReading() async throws {
    let (host, rooms) = open { $0.homes?[0].place = .away }
    var door = try #require(
      rooms.view?.parts.first { $0.home == SampleHouse.lake && $0.kind == .lock })
    door.reach = .away
    let lock = try #require(door.safer)
    #expect(lock.setting.value == .string("locked"))
    door.state = []
    let unlock = try #require(door.opener)
    #expect(unlock.setting.value == .string("unlocked"))
    host.ending = .success(.away)
    rooms.open(door, unlock)
    try await eventually("asked the daemon to wait") { !host.acts.isEmpty || !host.opened.isEmpty }
    #expect(host.acts.first?.setting == unlock.setting)
    #expect(host.opened.isEmpty)
    door.choice = .never
    #expect(door.opener == nil)
    door.home = nil
    #expect(door.safer == nil)
  }

  @Test func anAwayThermostatTakesAnExplicitTemperature() async throws {
    let (host, rooms) = open { $0.homes?[0].place = .away }
    var part = try #require(rooms.view?.parts.first { $0.home == SampleHouse.lake })
    part.kind = .thermostat
    part.abilities = [.target]
    part.reach = .away
    part.state = []
    #expect(rooms.temperaturesWhileAway(part).contains(205))
    #expect(part.flip == nil)
    rooms.act(part.id, HouseSetting(ability: .target, value: .integer(205)))
    try await eventually("asked for the temperature") { host.acts.count == 1 }
    #expect(host.acts.first?.setting.value == .integer(205))
    part.home = nil
    #expect(rooms.temperaturesWhileAway(part).isEmpty)
  }

  @Test func itsRoomsStandUnderItsName() {
    let (_, rooms) = open()
    #expect(rooms.rooms(in: nil).map(\.name) == ["Living room", "No room yet"])
    #expect(rooms.rooms(in: SampleHouse.lake).map(\.name) == ["Porch"])
    #expect(rooms.elsewhere.map(\.name) == ["Lake house"])
    #expect(Set(rooms.rooms.map(\.id)).count == rooms.rooms.count, "each has an id of its own")
    #expect(rooms.countLine == "5 things in 2 rooms")
  }

  @Test func aThingWithoutARoomStaysInItsHouse() {
    let (_, rooms) = open { house in
      for index in house.parts.indices where house.parts[index].home != nil {
        house.parts[index].room = nil
      }
    }
    #expect(rooms.rooms(in: SampleHouse.lake).map(\.parts.count) == [0, 2])
    #expect(rooms.rooms(in: nil).last?.parts.map(\.name) == ["Plug"])
    #expect(Set(rooms.rooms.map(\.id)).count == rooms.rooms.count)
  }

  @Test func eachHouseHasASentenceOfItsOwn() throws {
    let (_, rooms) = open()
    let lake = try #require(rooms.elsewhere.first)
    #expect(rooms.sentence.hasPrefix("1 thing is on."), "the lamp at the lake does not count here")
    #expect(rooms.sentence(of: lake) == "1 thing is on. The lake door is locked.")
    #expect(!rooms.sentence.lowercased().contains("lake door"))
  }

  /// The words of the server say why, and nothing here guesses.
  @Test func aHouseWhoseMacIsAwaySaysSo() throws {
    let line = "I cannot reach \"Lake house\" now, because your Mac there is away."
    let (_, rooms) = open {
      $0.homes?[0].place = .away
      $0.homes?[0].line = line
    }
    #expect(rooms.sentence(of: try #require(rooms.elsewhere.first)) == line)
    #expect(rooms.sentence.hasPrefix("1 thing is on."))
  }

  @Test func aNameThatIsInBothHousesIsToldWithItsHouse() throws {
    let (_, rooms) = open()
    let lamps = try #require(rooms.view).parts.filter { $0.name == "Reading lamp" }
    #expect(lamps.map { rooms.roomName(of: $0) } == ["Living room", "Porch, Lake house"])
  }

  @Test func homeHasNoSwitchOfAnotherHouse() {
    let (_, rooms) = open()
    #expect(!rooms.often.isEmpty && rooms.often.allSatisfy { $0.home == nil })
    let (_, alone) = open { $0.parts.removeAll { $0.home == nil } }
    #expect(alone.often.map(\.name) == ["Reading lamp"])
    #expect(alone.shortLine == "1 on · door locked")
  }

  @Test func aDeviceIsAddedInTheHouseThatWasChosen() async throws {
    let (host, rooms) = open { house in
      var far = SampleHouse.heard[0]
      (far.key, far.home) = ("matter:far", SampleHouse.lake)
      house.candidates = SampleHouse.heard + [far]
    }
    let adding = AddingModel(rooms: rooms, clock: QuickClock())
    #expect(adding.houses.map(\.name) == ["Home", "Lake house"])
    #expect(adding.new.map(\.key) == ["matter:new"])
    await adding.look(in: SampleHouse.lake)
    #expect(adding.new.map(\.key) == ["matter:far"])
    #expect(adding.sentence == "1 thing can be heard in “Lake house”.")
    let far = try #require(adding.new.first)
    adding.choose(far)
    adding.add(far, code: "34970112332")
    try await eventually("it was asked") { host.places.count == 2 }
    #expect(host.places == [SampleHouse.lake, SampleHouse.lake])
  }

  @Test func aSceneIsSavedForTheHouseThatWasChosen() async throws {
    let (host, rooms) = open { house in
      let lamps = house.parts.filter { $0.name == "Reading lamp" }
      house.groups = lamps.enumerated().map { index, lamp in
        HouseGroup(
          id: "grp_\(SampleHouse.ulid(800 + index))", name: "Evening", kind: .scene,
          members: [HouseMember(part: lamp.id)])
      }
    }
    #expect(rooms.houses.map(\.name) == ["Home", "Lake house"])
    #expect(
      Set(rooms.arranging.scenes.map { rooms.arranging.line(of: $0) }) == [
        "1 thing: Reading lamp", "1 thing in “Lake house”: Reading lamp",
      ])
    #expect(await rooms.arranging.save("Evening", in: SampleHouse.lake))
    #expect(await rooms.arranging.save("Evening"))
    #expect(host.saved == ["Evening", "Evening"])
    #expect(host.savedIn == [SampleHouse.lake, nil])

    // A name is taken in the house that has it, and in no other.
    host.arrangeFails = .refused(.conflict)
    #expect(await rooms.arranging.save("Porch", in: SampleHouse.lake) == false)
    #expect(
      rooms.arranging.words
        == "Something else in “Lake house” is called “Porch”. Take another name.")
    #expect(await rooms.arranging.save("Porch") == false)
    #expect(rooms.arranging.words?.hasPrefix("There is nothing to save") == true)
  }

  @Test func oneHouseAloneAsksNothing() {
    let house = SampleHouse.design()
    let host = StandInHouse(house.view)
    let rooms = RoomsModel(host: host)
    rooms.show(house.view)
    #expect(AddingModel(rooms: rooms).houses.isEmpty && rooms.houses.isEmpty)
    #expect(rooms.elsewhere.isEmpty && rooms.rooms.allSatisfy { $0.home == nil })
  }
}

/// Every wait is over at once.
private struct QuickClock: Clock {
  var now: ContinuousClock.Instant { .now }
  var minimumResolution: Duration { .zero }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try Task.checkCancellation()
  }
}
