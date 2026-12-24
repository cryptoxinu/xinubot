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
    #expect(sum(.large()).sentence == "20 things are on. 17.6° to 23.1° inside.")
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

  @Test func theDayOfASilenceIsSaid() {
    let day = 86_400_000
    #expect(evening.words(SampleHouse.evening - day) == "yesterday")
    #expect(evening.at(SampleHouse.evening - 3 * day) == "on Monday")
    #expect(evening.words(SampleHouse.evening - 40 * day) == "16 Jan")
  }
}
