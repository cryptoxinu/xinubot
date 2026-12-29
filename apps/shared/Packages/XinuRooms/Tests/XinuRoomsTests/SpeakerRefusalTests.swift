import Testing
import XinuProtocol

@testable import XinuRooms

@MainActor @Suite struct SpeakerRefusalTests {
  private let kitchen = "Kitchen speaker"
  private let words = "The speaker refused the volume change."

  private func playing(_ volume: Int64) -> JSONValue {
    .object(["play": .string("playing"), "volume": .integer(volume), "with": .array([])])
  }

  private func open() async throws -> Followed {
    var sample = SampleHouse.speakers()
    sample.change(kitchen) { $0.state[0].value = playing(20) }
    let house = Followed(sample)
    try await house.start()
    return house
  }

  private func assumeVolume(_ house: Followed, _ volume: Int64, at: Millis) async throws {
    house.host.tell(
      house.id(kitchen),
      {
        var sound = $0.state[0].value.fields
        sound["volume"] = .integer(volume)
        $0.state[0].value = .object(sound)
        $0.state[0].at = at
        $0.state[0].source = .assumed
      }, at: at)
    try await eventually("the assumption arrived") { house.model.asOf == at }
  }

  private func assumingVolumeAfterNext() async throws -> Followed {
    let house = try await open()
    let id = house.id(kitchen)
    let speaker = try #require(house.model.part(id))
    house.model.act(id, HouseSetting(ability: .media, value: .string("next")))
    try await eventually("Next left first") { house.host.acts.count == 1 }
    house.model.setVolume(speaker, 21)
    try await eventually("the volume followed") { house.host.acts.count == 2 }

    // The stream reaches Rooms while the answers to both taps are still held.
    try await assumeVolume(house, 21, at: SampleHouse.evening + 1000)
    #expect(house.model.assumed[id]?.value.fields["volume"] == .integer(21))
    #expect(house.model.asked[id]?.setting == house.host.acts.last?.setting)
    #expect(house.model.part(id)?.volume == 20)
    return house
  }

  private func refuseVolume(_ house: Followed) async throws {
    let id = house.id(kitchen)
    house.host.answer = HouseActAnswer(
      outcomes: [
        HouseActOutcome(part: id, result: .refused, at: SampleHouse.evening + 1500, words: words)
      ])
    try await eventually("the volume request ended") { house.model.asked[id] == nil }
  }

  private func reportNextTitle(_ house: Followed, volume: Int64) async throws {
    let id = house.id(kitchen)
    let at = SampleHouse.evening + 1500
    house.host.tell(
      id,
      {
        var sound = playing(volume).fields
        sound["title"] = .string("Second song")
        $0.state[0].value = .object(sound)
        $0.state[0].at = at
        $0.state[0].source = .set
      }, at: at)
    try await eventually("the new title arrived") {
      house.model.part(id)?.sound["title"]?.word == "Second song"
    }
  }

  private func expectRefusal(_ house: Followed) throws {
    let id = house.id(kitchen)
    let part = try #require(house.model.part(id))
    #expect(house.look(kitchen).line == words)
    #expect(house.model.line(of: part) == words)
    #expect(!house.look(kitchen).isWaiting)
    #expect(house.model.doing(id) == nil)
    #expect(part.volume == 20)
  }

  @Test func anAssumedVolumeAfterNextCannotHideARefusal() async throws {
    let house = try await assumingVolumeAfterNext()
    try await refuseVolume(house)
    try expectRefusal(house)

    let part = try #require(house.model.part(house.id(kitchen)))
    house.model.setVolume(part, 30)
    #expect(house.look(kitchen).line == "Volume to 30%")
  }

  @Test func dismissingTheSpeakerClearsOnlyItsOwnVolumeRefusal() async throws {
    let house = try await assumingVolumeAfterNext()
    let id = house.id(kitchen)
    house.model.open(id)
    try await refuseVolume(house)
    try await reportNextTitle(house, volume: 20)
    try expectRefusal(house)

    let bedroom = "Bedroom speaker"
    let other = try #require(house.model.part(house.id(bedroom)))
    let reason = "The bedroom volume did not change."
    let at = SampleHouse.evening + 2000
    house.host.answer = HouseActAnswer(
      outcomes: [HouseActOutcome(part: other.id, result: .refused, at: at, words: reason)])
    house.model.setVolume(other, 30)
    try await eventually("the other speaker refused") { house.look(bedroom).line == reason }

    house.model.opened = nil
    #expect(house.look(kitchen).line == "“Second song”")
    house.model.open(id)
    let part = try #require(house.model.part(id))
    #expect(house.model.line(of: part) == "Playing")
    #expect(part.volume == 20)
    #expect(house.look(bedroom).line == reason)
    #expect(house.model.line(of: other) == reason)
  }

  @Test func aRepeatedAssumedUpdateCannotRestartARefusedVolume() async throws {
    let house = try await assumingVolumeAfterNext()
    let id = house.id(kitchen)
    house.model.open(id)
    try await refuseVolume(house)
    let at = SampleHouse.evening + 1200
    house.host.tell(id, { _ in }, at: at)
    try await eventually("the repeat arrived") { house.model.asOf == at }
    try expectRefusal(house)

    house.model.opened = nil
    house.model.open(id)
    #expect(!house.look(kitchen).isNote)
    #expect(!house.look(kitchen).isWaiting)
    #expect(house.model.doing(id) == nil)
    try await assumeVolume(house, 30, at: at + 100)
    #expect(house.look(kitchen).line == "Volume to 30%")
  }

  @Test func aRepeatedSnapshotCannotRestartARefusedVolumeBeforeRollback() async throws {
    let house = try await assumingVolumeAfterNext()
    let id = house.id(kitchen)
    try await refuseVolume(house)
    house.host.view.asOf = SampleHouse.evening + 1200
    await house.model.readAgain()
    #expect(house.model.asOf == house.host.view.asOf)
    try expectRefusal(house)
    try await reportNextTitle(house, volume: 20)
    try expectRefusal(house)

    // After rollback a new request can ask for the same level.
    try await assumeVolume(house, 21, at: SampleHouse.evening + 2000)
    #expect(house.look(kitchen).isWaiting)
    #expect(house.model.doing(id)?.value.fields["volume"] == .integer(21))
  }

  @Test func rollbackBeforeRefusalKeepsTheVolumeRequestPending() async throws {
    let house = try await assumingVolumeAfterNext()
    let id = house.id(kitchen)
    try await reportNextTitle(house, volume: 20)
    #expect(house.model.asked[id]?.setting == house.host.acts.last?.setting)
    #expect(house.look(kitchen).isWaiting)
    #expect(house.look(kitchen).line == "Volume to 21%")
    try await refuseVolume(house)
    try expectRefusal(house)
    #expect(house.model.part(id)?.sound["title"]?.word == "Second song")
  }

  @Test func rollbackAfterRefusalKeepsTheNoteUntilItExpires() async throws {
    let house = try await assumingVolumeAfterNext()
    try await refuseVolume(house)
    try expectRefusal(house)
    try await eventually("the refusal is timed") { house.clock.waits.contains(RoomsModel.noteEnd) }
    try await reportNextTitle(house, volume: 20)
    try expectRefusal(house)

    house.clock.pass(RoomsModel.noteEnd)
    try await eventually("the tile shows the new title") {
      house.look(kitchen).line == "“Second song”"
    }
  }

  @Test func aChangedRoundedVolumeAfterNextStillSettlesTheRequest() async throws {
    let house = try await assumingVolumeAfterNext()
    defer { house.host.ending = .success(.confirmed) }
    let id = house.id(kitchen)
    try await reportNextTitle(house, volume: 22)
    #expect(house.model.asked[id] == nil)
    #expect(house.model.part(id)?.volume == 22)
    #expect(!house.look(kitchen).isWaiting)
    #expect(house.look(kitchen).line == "“Second song”")
  }

  @Test func aReportedVolumeOneStepAwayStillSettlesTheRequest() async throws {
    let house = try await open()
    let id = house.id(kitchen)
    let speaker = try #require(house.model.part(id))
    house.model.setVolume(speaker, 21)
    defer { house.host.ending = .success(.confirmed) }
    try await eventually("the volume was asked for") { house.host.acts.count == 1 }
    house.host.tell(id) {
      $0.state[0].value = playing(22)
      $0.state[0].at = SampleHouse.evening + 1000
    }
    try await eventually("the speaker answered first") { house.model.asked[id] == nil }
    #expect(house.model.part(id)?.volume == 22)
    #expect(!house.look(kitchen).isWaiting)
  }
}
