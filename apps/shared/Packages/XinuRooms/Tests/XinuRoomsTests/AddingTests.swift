import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

@MainActor @Suite struct AddingTests {
  private let code = "34970112332"

  private func open() -> (host: StandInHouse, rooms: RoomsModel, adding: AddingModel) {
    var sample = SampleHouse.design()
    sample.change { $0.candidates = SampleHouse.heard }
    let host = StandInHouse(sample.view)
    let rooms = RoomsModel(host: host)
    rooms.show(sample.view)
    return (host, rooms, AddingModel(rooms: rooms))
  }

  private func plug(in house: inout HouseView) {
    guard var part = house.parts.first(where: { $0.name == "Coffee machine" }) else { return }
    (part.id, part.name, part.room) = ("prt_01JZ0000000000000000000099", "Plug", nil)
    house.parts.append(part)
  }

  @Test func onlyACodeIsTakenForOne() {
    #expect(AddingModel.code(in: " 3497-011-2332 ") == code)
    #expect(AddingModel.code(in: "mt:y.k9042c00ka0648g00") == "MT:Y.K9042C00KA0648G00")
    for text in ["", "3497011233", "https://pair.example/code", "٣٤٩٧٠١١٢٣٣٢", "3497011233a"] {
      #expect(AddingModel.code(in: text) == nil, "\(text)")
    }
  }

  /// The code goes into one request, and nothing that a screen draws from holds it afterwards.
  @Test func theNewThingIsShownAndItsCodeIsForgotten() async throws {
    let (host, rooms, adding) = open()
    let new = try #require(adding.new.first)
    adding.choose(new)
    plug(in: &host.view)
    adding.add(new, code: code)
    #expect(adding.step == .adding)
    try await eventually("added") { adding.step == .added }
    #expect(adding.added.map(\.id) == ["prt_01JZ0000000000000000000099"])
    #expect(host.codes == [code])
    for model in [adding as Any, rooms as Any] {
      // The stand-in for the server remembers what it was sent. Everything else is looked through.
      for part in Mirror(reflecting: model).children
      where part.label != "host" && part.label != "rooms" {
        var words = ""
        dump(part.value, to: &words, maxDepth: 6)
        #expect(!words.contains(code), "\(part.label ?? "")")
      }
    }
  }

  /// The pages of the system, which give a code or none.
  private struct Pages: NewDevices {
    var code: String?
    var fails = false
    let heard = Heard()
    @MainActor final class Heard {
      var isAdded: Bool?
      var times = 0
    }
    struct Closed: Error {}
    func take(_ add: @escaping @MainActor (String) async -> Bool) async throws {
      heard.times += 1
      if let code { heard.isAdded = await add(code) }
      if fails { throw Closed() }
    }
  }

  @Test func whatTheIPhoneTakesInIsAddedByTheServer() async throws {
    let (host, rooms, adding) = open()
    defer { withExtendedLifetime(rooms) {} }
    plug(in: &host.view)
    let pages = Pages(code: "MT:Y.K9042C00KA0648G00")
    adding.takeNew(pages)
    try await eventually("added") { pages.heard.isAdded != nil }
    #expect(pages.heard.isAdded == true && adding.step == .added && adding.isByPhone)
    #expect(host.codes == ["MT:Y.K9042C00KA0648G00"])

    // The page of the system hears that the server did not join, and the reason stands on ours.
    host.pairing = HousePairAnswer(state: .wrongCode, words: "That code did not work.")
    let second = Pages(code: "MT:Y.K9042C00KA0648G00", fails: true)
    adding.takeNew(second)
    try await eventually("said") { second.heard.isAdded != nil }
    #expect(second.heard.isAdded == false)
    #expect(adding.step == .failed("That code did not work.", nil, nil))
  }

  @Test func withTheServerAwayTheIPhoneTakesNothingIn() async throws {
    let (_, rooms, adding) = open()
    let pages = Pages(fails: true)
    adding.takeNew(pages)
    try await eventually("closed") { adding.problem != nil }
    #expect(adding.step == .list && pages.heard.times == 1)
    var away = try #require(rooms.view)
    (away.place, away.line) = (.away, "The server is not at home.")
    rooms.show(away)
    adding.takeNew(pages)
    #expect(adding.problem == "The server is not at home." && pages.heard.times == 1)
  }

  @Test func whatWentWrongIsSaidAndTheSameThingCanBeTriedAgain() async throws {
    let (host, rooms, adding) = open()
    defer { withExtendedLifetime(rooms) {} }
    let new = try #require(adding.new.first)
    host.pairing = HousePairAnswer(state: .wrongCode, words: "That code did not work.")
    adding.add(new, code: code)
    try await eventually("said") { adding.step == .failed("That code did not work.", new, nil) }
  }

  /// Whether it has a home is in its sign. "New" is only how the server tells what turned up later.
  @Test(arguments: [("firstEvening", ["matter_new"], ["matter"]), ("nextWeek", [], ["matter"])])
  func whatHasAHomeIsSharedFromThere(story: String, new: [String], shared: [String]) throws {
    let house = try Story.named(story).view
    let rooms = RoomsModel(host: StandInHouse(house))
    rooms.show(house)
    let adding = AddingModel(rooms: rooms)
    #expect(adding.new.map(\.sign) == new)
    #expect(adding.shared.map(\.sign) == shared)
  }

  /// The code is used up: "not added" would send somebody back to it for nothing.
  @Test func whatIsAddedIsAddedAlsoWhenTheHouseCannotBeRead() async throws {
    let house = Followed(.design())
    try await house.start()
    let adding = AddingModel(rooms: house.model)
    plug(in: &house.host.view)
    house.host.failures = 1
    adding.add(nil, code: code)
    try await eventually("added") { adding.step == .added }
    #expect(adding.added.isEmpty)
    try await eventually("a wait") { house.clock.waits.contains(.seconds(1)) }
    house.clock.pass(.seconds(1))
    try await eventually("there") { adding.added.map(\.name) == ["Plug"] }

    house.host.failures = 1
    adding.rename("prt_01JZ0000000000000000000099", "Kettle")
    try await eventually("changed") { house.host.changes.count == 1 && house.host.failures == 0 }
    try await Task.sleep(for: .milliseconds(20))
    #expect(adding.problem == nil)
  }

  @Test func aClosedPageLeavesTheEndForRooms() async throws {
    let (host, rooms, adding) = open()
    host.pairing = HousePairAnswer(state: .noAnswer, words: "It does not answer.")
    adding.add(nil, code: code)
    adding.close()
    #expect(rooms.left === adding)
    try await eventually("ended") { adding.step == .failed("It does not answer.", nil, nil) }
    #expect(rooms.left?.short == "Not added")
    // Seen and closed, it is over.
    adding.close()
    #expect(rooms.left == nil)
  }

  @Test func aDeviceWithoutPartsCanBeSeenAndRemoved() async throws {
    var sample = SampleHouse.small()
    sample.change {
      $0.bare = [
        HouseDevice(
          id: "dev_01JZ0000000000000000000077", name: "Box", kind: .other, reach: .noAnswer,
          since: SampleHouse.evening, room: $0.rooms[0].id)
      ]
    }
    let house = Followed(sample)
    try await house.start()
    let box = try #require(house.model.connected.last)
    #expect([box.name, box.line] == ["Box", "Living room"])
    house.host.view.bare = []
    #expect(await house.model.remove(box) == "Box is removed.")
    #expect(house.host.removed == ["dev_01JZ0000000000000000000077"])
    #expect(!house.model.connected.contains { $0.name == "Box" })
  }

  @Test func whatANewNameChangedElsewhereIsSaid() async throws {
    let (host, rooms, adding) = open()
    defer { withExtendedLifetime(rooms) {} }
    host.also = "“Lamp” means the desk lamp no longer."
    adding.rename("prt_01JZ0000000000000000000099", "  ")
    #expect(host.changes.isEmpty)
    adding.rename("prt_01JZ0000000000000000000099", " Lamp ")
    try await eventually("said") { adding.alsoChanged == "“Lamp” means the desk lamp no longer." }
    #expect(host.changes.first?.body == ["name": .string("Lamp")])
  }

  /// It left, and then the way was gone. "Not added" would be a guess, so the same question goes until it is answered.
  @Test func whatHasLeftIsNotKnownUntilTheServerSaysHowItEnded() async throws {
    let house = Followed(.design())
    try await house.start()
    let adding = AddingModel(rooms: house.model, clock: house.clock)
    house.host.pairFails = [.noWord, .notSent]
    adding.add(nil, code: code)
    try await eventually("not known") { adding.step == .notKnown }
    house.host.link = .hostSilent(.now)
    try await eventually("a break") { house.model.isOld }
    adding.close()
    #expect(house.model.left?.short == "Not known yet")
    try await eventually("a pause") { house.clock.waits.contains(AddingModel.pause) }
    house.clock.pass(AddingModel.pause)
    plug(in: &house.host.view)
    house.host.link = .live
    try await eventually("asked again") { house.host.pairs.count == 2 }
    try await eventually("a pause") { house.clock.waits.contains(AddingModel.pause) }
    #expect(adding.step == .notKnown, "this question did not leave, the first one did")
    house.clock.pass(AddingModel.pause)
    try await eventually("added") { adding.step == .added }
    #expect(house.host.pairs.count == 3 && Set(house.host.pairs).count == 1)
    #expect(adding.added.map(\.name) == ["Plug"])
    #expect(house.model.left === adding)
  }

  /// Whoever goes back to the list is not brought to the end of an adding that they left.
  @Test func whoGoesBackIsNotAskedForAnyMore() async throws {
    let house = Followed(.design())
    try await house.start()
    let adding = AddingModel(rooms: house.model, clock: house.clock)
    house.host.pairFails = [.noWord]
    adding.add(nil, code: code)
    try await eventually("a pause") { house.clock.waits.contains(AddingModel.pause) }
    adding.backToList()
    try await eventually("over") { !house.clock.waits.contains(AddingModel.pause) }
    #expect(adding.step == .list)
    #expect(house.host.pairs.count == 1)
  }

  /// Rooms keeps the adding for its page. The adding does not keep Rooms.
  @Test func anAddingThatNobodyLooksAtKeepsNothing() async throws {
    let view = SampleHouse.design().view
    let host = StandInHouse(view)
    weak var kept: RoomsModel?
    do {
      let rooms = RoomsModel(host: host)
      kept = rooms
      rooms.show(view)
      let adding = AddingModel(rooms: rooms)
      adding.add(nil, code: code)
      adding.close()
      try await eventually("ended") { rooms.left?.step == .added }
    }
    try await eventually("let go") { kept == nil }
  }

  /// A thing that lives in another app has its code there, and the words say so until it is added.
  @Test func theCodeOfAnAppIsLookedForInThatApp() async throws {
    let (host, rooms, adding) = open()
    defer { withExtendedLifetime(rooms) {} }
    func place() -> String? {
      guard case .code(let thing, let app) = adding.step else { return nil }
      return AddingModel.place(of: thing, from: app)
    }
    let inTheApp = "Apple Home shows it: a small square, or eleven digits."
    adding.show(.appleHome)
    adding.askForCode()
    #expect(place() == inTheApp)
    host.pairing = HousePairAnswer(state: .wrongCode, words: "That code did not work.")
    adding.add(nil, code: code)
    try await eventually("failed") { if case .failed = adding.step { true } else { false } }
    adding.tryAgain()
    #expect(place() == inTheApp)
    // Without an app it is a new thing, and that has its code on itself.
    adding.backToList()
    adding.askForCode()
    #expect(place()?.hasPrefix("It is on the thing or on its box") == true)
    adding.choose(try #require(adding.new.first))
    #expect(place()?.contains("on its box") == true)
  }
}
