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
    try await eventually("added") { adding.step == .added(["prt_01JZ0000000000000000000099"]) }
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

  @Test func whatWentWrongIsSaidAndTheSameThingCanBeTriedAgain() async throws {
    let (host, _, adding) = open()
    let new = try #require(adding.new.first)
    host.pairing = HousePairAnswer(state: .wrongCode, words: "That code did not work.")
    adding.add(new, code: code)
    try await eventually("said") { adding.step == .failed("That code did not work.", new) }
  }

  @Test func whatANewNameChangedElsewhereIsSaid() async throws {
    let (host, _, adding) = open()
    host.also = "“Lamp” means the desk lamp no longer."
    adding.rename("prt_01JZ0000000000000000000099", "  ")
    #expect(host.changes.isEmpty)
    adding.rename("prt_01JZ0000000000000000000099", " Lamp ")
    try await eventually("said") { adding.alsoChanged == "“Lamp” means the desk lamp no longer." }
    #expect(host.changes.first?.body == ["name": .string("Lamp")])
  }
}
