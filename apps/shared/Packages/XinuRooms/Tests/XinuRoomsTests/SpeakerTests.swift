import Look
import SwiftUI
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// A speaker says what plays, how loud and with whom, and is asked for one thing at a time.
@MainActor @Suite struct SpeakerTests {
  private let kitchen = "Kitchen speaker"
  private let living = "Living room speaker"
  private let bedroom = "Bedroom speaker"

  private func open(_ house: SampleHouse = .speakers()) async throws -> Followed {
    let followed = Followed(house)
    try await followed.start()
    return followed
  }

  private func part(_ house: Followed, _ name: String) -> HousePart {
    house.model.part(house.id(name))!
  }

  private func media(_ value: JSONValue) -> HouseSetting {
    HouseSetting(ability: .media, value: value)
  }

  private func sounds(_ part: inout HousePart, _ change: JSONObject) {
    let before = part.state[0].value.fields
    part.state[0].value = .object(before.merging(change) { $1 })
    part.state[0].at += 60_000
  }

  @Test func theTileSaysWhatPlaysAndWithWhom() async throws {
    let house = try await open()
    #expect(house.look(kitchen).line == "“Blue Morning” · with Living room")
    #expect(house.look(kitchen).look == .on)
    #expect(house.look(bedroom).line == "Paused" && house.look(bedroom).look == .off)
    house.host.tell(house.id(kitchen)) {
      sounds(&$0, ["title": .string(""), "radio": .bool(true), "muted": .bool(true)])
    }
    try await eventually("the radio") {
      house.look(kitchen).line == "Radio · muted · with Living room"
    }
    // What was playing when it was last heard is no word of now.
    house.host.tell(house.id(kitchen)) { $0.reach = .lost }
    try await eventually("old") { house.look(kitchen).line.hasPrefix("Was playing ") }
  }

  @Test func bothRoomsNameTheSameMusicAndEachOther() async throws {
    let house = try await open(.speakersWithLongNames())
    let children = part(house, "Children’s room speaker")
    let garden = part(house, "Terrace and winter garden speaker")
    #expect(children.isPlaying && garden.isPlaying)
    #expect(children.with == [garden.id])
    #expect(garden.with == [children.id])
    let title = try #require(HouseWords.title(of: children))
    #expect(house.look(children.name).line == "\(title) · with Terrace and winter garden")
    #expect(house.look(garden.name).line == "\(title) · with Children’s room")
    #expect(garden.sound["by"] == children.sound["by"])
  }

  @Test func zeroVolumeStillPlaysAndOnlyMuteAddsANotice() async throws {
    let house = try await open(.speakersWithLongNames())
    let radio = part(house, "Workshop speaker")
    #expect(radio.volume == 0 && radio.isPlaying)
    #expect(house.model.line(of: radio) == "Playing")

    func texts(_ speaker: HousePart) -> Int {
      let controls = SpeakerControls(model: house.model, part: speaker)
      return AddedHyphens.look(at: controls, size: .large).texts
    }
    var unknown = radio
    sounds(&unknown, ["volume": .null])
    var muted = radio
    sounds(&muted, ["muted": .bool(true)])
    let zero = texts(radio)
    #expect(zero >= texts(unknown) + 2, "The volume label and percentage are both visible.")
    #expect(texts(muted) > zero, "Mute is shown separately from the level.")

    house.model.setVolume(radio, 10)
    try await eventually("the volume was sent") { house.host.acts.count == 1 }
    let act = try #require(house.host.acts.first)
    #expect(act.part == radio.id && act.setting == media(.object(["volume": .integer(10)])))
  }

  @Test func aRoomThatIsTouchedJoinsWhatPlays() async throws {
    let house = try await open()
    let model = house.model
    #expect(
      model.speakers(beside: part(house, kitchen)).map(model.shortName) == [
        "Living room", "Bedroom",
      ])
    #expect(model.plays(part(house, living), with: part(house, kitchen)))
    #expect(!model.plays(part(house, bedroom), with: part(house, kitchen)))
    model.join(part(house, bedroom), part(house, kitchen), true)
    #expect(model.plays(part(house, bedroom), with: part(house, kitchen)))
    #expect(house.look(bedroom).line == "Joining")
    model.join(part(house, living), part(house, kitchen), false)
    #expect(!model.plays(part(house, living), with: part(house, kitchen)))
    #expect(house.look(living).line == "Leaving the others")
    try await eventually("both were asked") { house.host.acts.count == 2 }
    let asked = Dictionary(
      uniqueKeysWithValues: house.host.acts.map { ($0.part, $0.setting) })
    let toKitchen: JSONValue = .object(["with": .string(house.id(kitchen))])
    #expect(asked[house.id(bedroom)] == media(toKitchen))
    #expect(asked[house.id(living)] == media(.string("alone")))
  }

  /// From the sheet of the silent room too: the music does not end where it plays.
  @Test func theSilentRoomGoesToTheOneThatPlays() async throws {
    let house = try await open()
    house.model.join(part(house, kitchen), part(house, bedroom), true)
    try await eventually("it was asked") { house.host.acts.count == 1 }
    #expect(house.host.acts[0].part == house.id(bedroom))
    let toKitchen: JSONValue = .object(["with": .string(house.id(kitchen))])
    #expect(house.host.acts[0].setting == media(toKitchen))
    #expect(house.model.plays(part(house, kitchen), with: part(house, bedroom)))
  }

  @Test func theVolumeGoesWhereTheFingerPutsIt() async throws {
    var sample = SampleHouse.speakers()
    sample.change(living) { $0.limits.loudest = 70 }
    let house = try await open(sample)
    house.model.setVolume(part(house, kitchen), 90)
    house.model.setVolume(part(house, living), 65)
    try await eventually("both were asked") { house.host.acts.count == 2 }
    let asked = Dictionary(
      uniqueKeysWithValues: house.host.acts.map { ($0.part, $0.setting) })
    #expect(asked[house.id(kitchen)] == media(.object(["volume": .integer(90)])))
    #expect(asked[house.id(living)] == media(.object(["volume": .integer(65)])))
    #expect(house.look(kitchen).line == "Volume to 90%")
    house.model.setLoudest(house.id(kitchen), 30)
    try await eventually("the limit was sent") { house.host.changes.count == 1 }
    #expect(house.host.changes[0].body == ["loudest": .integer(30)])
  }

  /// A new title is not known before the speaker says it, and the old one is not shown as if it played still.
  @Test func nextEndsWithTheAnswerOfTheSpeaker() async throws {
    let house = try await open()
    house.model.act(house.id(kitchen), media(.string("next")))
    #expect(house.look(kitchen).line == "Next title" && house.look(kitchen).isWaiting)
    house.host.ending = .success(.confirmed)
    try await eventually("it was taken") { !house.look(kitchen).isWaiting }
    #expect(house.look(kitchen).line == "Playing · with Living room")
    house.host.tell(house.id(kitchen)) { sounds(&$0, ["title": .string("Second Song")]) }
    try await eventually("the new one") {
      house.look(kitchen).line == "“Second Song” · with Living room"
    }
  }

  /// The whole of what a speaker tells comes with each wish. Said is only what is to be another.
  @Test func whatSomebodyElseAskedForIsSaidAsThat() async throws {
    let house = try await open()
    for (change, words) in [
      (["volume": .integer(30)], "Volume to 30%"), (["play": .string("paused")], "Pausing"),
      (["with": .array([])], "Leaving the others"),
    ] as [(JSONObject, String)] {
      house.host.tell(house.id(kitchen)) {
        sounds(&$0, change)
        $0.state[0].source = .assumed
      }
      try await eventually("\(words)") { house.look(kitchen).line == words }
      house.host.tell(house.id(kitchen)) { part in
        part = SampleHouse.speakers().view.parts.first { $0.id == part.id }!
        part.state[0].at += 60_000
      }
      try await eventually("as before") { !house.look(kitchen).isWaiting }
    }
  }

  @Test func aTapPausesAndASecondOneTakesThatBack() async throws {
    let house = try await open()
    house.model.tap(house.id(kitchen))
    #expect(house.look(kitchen).line == "Pausing")
    house.model.tap(house.id(kitchen))
    try await eventually("both were asked") { house.host.acts.count == 2 }
    #expect(house.look(kitchen).line == "Starting")
  }

  @Test func aFailedPlaySaysWhatChanged() async throws {
    let house = try await open()
    let id = house.id(bedroom)
    let words = "Volume lowered to 10%. Playback did not start."
    let at = SampleHouse.evening + 500
    house.host.answer = HouseActAnswer(
      outcomes: [
        HouseActOutcome(part: house.id(kitchen), result: .confirmed, at: at),
        HouseActOutcome(part: id, result: .failed, at: at, words: words),
      ], words: "Could not play.")
    house.model.tap(id)
    #expect(house.look(bedroom).line == "Starting")
    try await eventually("the tap ended") { house.model.asked[id] == nil }
    let tile = house.look(bedroom)
    #expect(tile.line == words)
    #expect(tile.spokenLine == "Volume lowered to 10 percent. Playback did not start.")
    #expect(house.model.line(of: part(house, bedroom)) == words)
    #expect(!tile.isWaiting && tile.look == .off)
    #expect(!part(house, bedroom).isPlaying)

    // The speaker can report its new volume after the answer to the tap.
    house.host.tell(id) { sounds(&$0, ["volume": .integer(10)]) }
    try await eventually("the lower volume") { part(house, bedroom).volume == 10 }
    #expect(house.look(bedroom).line == words)
    #expect(!part(house, bedroom).isPlaying)

    house.host.answer = HouseActAnswer(
      outcomes: [HouseActOutcome(part: id, result: .confirmed, at: SampleHouse.evening + 1500)])
    house.model.tap(id)
    #expect(house.look(bedroom).line == "Starting")
    try await eventually("the next tap ended") { house.model.asked[id] == nil }
    #expect(house.look(bedroom).look == .on)
  }

  @Test func aPlayThatWasDoneSaysWhatElseCameOfIt() async throws {
    let house = try await open()
    let id = house.id(bedroom)
    let words = "I couldn't check how loud Bath speaker is."
    house.host.answer = HouseActAnswer(outcomes: [
      HouseActOutcome(
        part: id, result: .confirmed, at: SampleHouse.evening + 500, words: words)
    ])
    house.model.tap(id)
    try await eventually("the tap ended") { house.model.asked[id] == nil }
    #expect(house.look(bedroom).line == words)
    #expect(house.look(bedroom).look == .on)
    // The speaker tells what it plays right after the answer.
    house.host.tell(id) { sounds(&$0, ["play": .string("playing"), "title": .string("Song")]) }
    try await eventually("the title is here") {
      part(house, bedroom).sound["title"] == .string("Song")
    }
    #expect(house.look(bedroom).line == words)
  }

  @Test func whatElseCameOfAPlayIsSaidAlsoWhenTheSpeakerWasFaster() async throws {
    let house = try await open()
    let id = house.id(bedroom)
    let words = "Bath speaker turned down to 50."
    house.host.answer = nil
    house.host.ending = nil
    house.model.tap(id)
    house.host.tell(id) { sounds(&$0, ["play": .string("playing"), "title": .string("Song")]) }
    try await eventually("the speaker ended the tap") { house.model.asked[id] == nil }
    #expect(!house.look(bedroom).isNote)
    house.host.answer = HouseActAnswer(outcomes: [
      HouseActOutcome(
        part: id, result: .confirmed, at: SampleHouse.evening + 500, words: words)
    ])
    try await eventually("the words are there") { house.look(bedroom).line == words }
    #expect(house.look(bedroom).look == .on)
  }

  @Test func aFailedPlayFallsBackToTheAnswerThenTheSpeaker() async throws {
    let house = try await open()
    let id = house.id(bedroom)
    let words = "The speaker did not start."
    let failed = HouseActOutcome(part: id, result: .failed, at: SampleHouse.evening + 500)
    house.host.answer = HouseActAnswer(outcomes: [failed], code: .houseRefused, words: words)
    house.model.tap(id)
    try await eventually("the tap ended") { house.model.asked[id] == nil }
    #expect(house.look(bedroom).line == words)

    house.host.answer = HouseActAnswer(outcomes: [failed], code: .houseRefused)
    house.model.tap(id)
    try await eventually("the next tap ended") { house.model.asked[id] == nil }
    #expect(house.look(bedroom).line == "Paused")
    #expect(!house.look(bedroom).isWaiting)
  }

  @Test func speakersThatAreHeardAreOneQuestion() async throws {
    var sample = SampleHouse.design()
    sample.change { view in
      view.candidates = ["Kitchen", "Bedroom"].map { name in
        HouseCandidate(
          key: "sonos:\(name)", driver: "sonos", sign: "sonos", shown: name, way: .nothing,
          says: "", isNew: true, kind: .speaker)
      }
    }
    let house = try await open(sample)
    let adding = AddingModel(rooms: house.model)
    let one = try #require(adding.new.first)
    #expect(adding.new.count == 1)
    #expect(HouseWords.isHere(adding.together(one)) == "2 new speakers are here. Add them?")
    #expect(HouseWords.ownWords(adding.together(one)) == "“Kitchen” and “Bedroom”.")
    adding.putAway(one)
    try await eventually("both are put away") {
      house.host.putAway == ["sonos:Kitchen", "sonos:Bedroom"]
    }
  }

  /// Whatever it is: the lamp of a maker too. A speaker that is itself at home is taken out in Rooms.
  @Test func whatCameWithAnAccountLeavesWithIt() {
    var house = SampleHouse.speakers()
    house.room("Study") {
      $0.light("Lamp of a maker", level: 40, light: nil)
      $0.change("Lamp of a maker") { $0.ofAccount = true }
      $0.light("Own lamp", level: 40, light: nil)
      $0.part("Own speaker", .speaker, [(.media, .object(["play": .string("paused")]))])
    }
    let model = RoomsModel(host: StandInHouse(house.view))
    model.show(house.view)
    #expect(model.connected.map(\.isOfAccount) == [true, true, true, true, false, false])
    #expect(
      model.connected.map(\.line) == [
        "Kitchen · remove it in Connections", "Living room · remove it in Connections",
        "Bedroom · remove it in Connections", "Study · remove it in Connections", "Study", "Study",
      ])
  }
}
