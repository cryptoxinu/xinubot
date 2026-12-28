import Testing
import XinuProtocol

@testable import XinuRooms

@MainActor @Suite struct SpeakerRefusalTests {
  private let kitchen = "Kitchen speaker"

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

  @Test func anAssumedVolumeAfterNextCannotHideARefusal() async throws {
    let house = try await open()
    let id = house.id(kitchen)
    let speaker = try #require(house.model.part(id))
    house.model.act(id, HouseSetting(ability: .media, value: .string("next")))
    try await eventually("Next left first") { house.host.acts.count == 1 }
    house.model.setVolume(speaker, 21)
    try await eventually("the volume followed") { house.host.acts.count == 2 }

    // The stream reaches Rooms while the answers to both taps are still held.
    house.host.tell(id) {
      $0.state[0].value = playing(21)
      $0.state[0].at = SampleHouse.evening + 1000
      $0.state[0].source = .assumed
    }
    try await eventually("the assumption arrived") { house.model.assumed[id] != nil }
    #expect(house.model.asked[id]?.setting == house.host.acts.last?.setting)
    #expect(house.model.part(id)?.volume == 20)

    let words = "The speaker refused the volume change."
    house.host.answer = HouseActAnswer(
      outcomes: [
        HouseActOutcome(part: id, result: .refused, at: SampleHouse.evening + 1500, words: words)
      ])
    try await eventually("the volume request ended") { house.model.asked[id] == nil }
    let part = try #require(house.model.part(id))
    #expect(house.look(kitchen).line == words)
    #expect(house.model.line(of: part) == words)
    #expect(!house.look(kitchen).isWaiting)
    #expect(house.model.doing(id) == nil)
    #expect(part.volume == 20)

    house.model.setVolume(part, 30)
    #expect(house.look(kitchen).line == "Volume to 30%")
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
