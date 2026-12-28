import Testing
import XinuProtocol

@testable import XinuRooms

@MainActor @Suite struct FollowerVolumeTests {
  @Test func aFollowerWithOnlyVolumeOpensItsControlsAndSendsOnlyVolume() async throws {
    let name = "Bedroom speaker"
    var sample = SampleHouse.speakers()
    sample.change(name) { $0.state[0].value = .object(["volume": .integer(17)]) }
    let house = Followed(sample)
    try await house.start()
    let id = house.id(name)
    let part = try #require(house.model.part(id))
    #expect(part.answers && part.isSpeaker && !part.isGuarded)
    #expect(part.volume == 17)
    #expect(part.flip == nil)

    house.model.tap(id)
    #expect(house.model.opened == id)
    house.host.ending = .success(.confirmed)
    house.model.setVolume(part, 12)
    try await eventually("the new volume was confirmed") { house.model.part(id)?.volume == 12 }
    #expect(house.model.part(id)?.flip == nil)
    #expect(house.host.acts.count == 1)
    let sent = try #require(house.host.acts.first)
    #expect(sent.part == id)
    #expect(sent.setting == HouseSetting(ability: .media, value: .object(["volume": .integer(12)])))
  }
}
