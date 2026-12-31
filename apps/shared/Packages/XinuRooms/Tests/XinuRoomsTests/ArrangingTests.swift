import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// Scenes, groups and rooms: what a tap sends, and that nothing is called done before the things have said so.
@MainActor @Suite struct ArrangingTests {
  private func open(_ house: SampleHouse = .arranged()) async throws -> Followed {
    let followed = Followed(house)
    try await followed.start()
    return followed
  }
  private func scene(_ name: String, _ house: Followed) -> HouseGroup {
    house.host.view.groups.first { $0.name == name }!
  }

  @Test func aSceneIsSetWhenEveryThingHasSaidSo() async throws {
    let house = try await open()
    let arranging = house.model.arranging
    #expect(arranging.scenes.map(\.name) == ["Evening", "Good night"])
    #expect(arranging.groups.map(\.name) == ["Downstairs"])
    let night = scene("Good night", house)
    arranging.run(night)
    // The second tap on it while it runs is the same tap.
    arranging.run(night)
    #expect(arranging.running == [night.id])
    #expect(arranging.said == nil)
    house.host.ending = .success(.confirmed)
    try await eventually("it is set") { arranging.said == "Good night is set." }
    #expect(house.host.groupActs.map(\.group) == [night.id])
    #expect(arranging.running.isEmpty)
  }

  /// A lamp that stays silent is named once, however many values the scene has for it.
  @Test func whatDidNotDoItIsNamed() async throws {
    let house = try await open()
    let (lamp, strip) = (house.id("Big lamp"), house.id("Shelf strip"))
    let end = { (part: PartId, result: HouseActOutcome.Result) in
      HouseActOutcome(part: part, result: result, at: SampleHouse.evening)
    }
    house.host.answer = HouseActAnswer(
      outcomes: [end(lamp, .noAnswer), end(lamp, .noAnswer), end(strip, .confirmed)])
    let arranging = house.model.arranging
    arranging.run(scene("Evening", house))
    try await eventually("told") { arranging.said == "Big lamp did not do it." }
    house.host.answer = HouseActAnswer(outcomes: [end(lamp, .sent), end(strip, .confirmed)])
    arranging.run(scene("Evening", house))
    try await eventually("under way") { arranging.said == "On its way." }
    (house.host.answer, house.host.ending) = (nil, .failure(.noWord))
    arranging.run(scene("Evening", house))
    try await eventually("nobody knows") { arranging.said == "Not known whether it was done." }
  }

  @Test func aGroupIsSwitchedWithOneValue() async throws {
    let house = try await open()
    house.host.ending = .success(.confirmed)
    let group = scene("Downstairs", house)
    #expect(house.model.arranging.canSwitch(group))
    house.model.arranging.turn(group, on: false)
    try await eventually("told") { house.model.arranging.said == "Downstairs: all off." }
    #expect(
      house.host.groupActs.map(\.setting)
        == [HouseSetting(ability: .power, value: .string("off"))])
  }

  /// A lock is no part of a scene, and a lamp comes into it as it is now.
  @Test func whatIsTakenIntoASceneIsAsItIsNow() async throws {
    let house = try await open()
    let evening = scene("Evening", house)
    let arranging = house.model.arranging
    let others = arranging.others(for: evening).map(\.name)
    #expect(others.contains("Hall light") && others.contains("Coffee machine"))
    #expect(!others.contains("Front door") && !others.contains("Garage door"))
    // It does not answer, so nobody knows how it is.
    #expect(!others.contains("Desk lamp"))
    let hall = try #require(house.model.view?.parts.first { $0.name == "Hall light" })
    await arranging.take(hall, into: evening)
    guard case .array(let members)? = house.host.arranged.last?.body["members"] else {
      Issue.record("no members were sent")
      return
    }
    #expect(members.count == 3)
    #expect(
      members.last
        == .object([
          "part": .string(hall.id),
          "set": .array([
            .object(["ability": .string("white"), "value": .integer(3500)]),
            .object(["ability": .string("level"), "value": .integer(80)]),
            .object(["ability": .string("power"), "value": .string("on")]),
          ]),
        ]))
  }

  /// What was in it keeps its own values, and the last thing stays.
  @Test func whatIsTakenOutLeavesTheRestAsItWas() async throws {
    let house = try await open()
    let evening = scene("Evening", house)
    await house.model.arranging.take(house.id("Big lamp"), outOf: evening)
    #expect(
      house.host.arranged.last?.body["members"] == .array([evening.members[1].json]))
    var one = evening
    one.members = [evening.members[0]]
    let before = house.host.arranged.count
    await house.model.arranging.take(house.id("Big lamp"), outOf: one)
    #expect(house.host.arranged.count == before)
  }

  @Test func aRoomMovesByOnePlace() async throws {
    let house = try await open()
    let arranging = house.model.arranging
    let rooms = house.model.rooms
    #expect(!arranging.canMove(rooms[0], by: -1) && arranging.canMove(rooms[0], by: 1))
    await arranging.move(rooms[0], by: 1)
    #expect(
      house.host.arranged.map(\.body)
        == [["order": .integer(0)], ["order": .integer(1)]])
    #expect(house.model.rooms.prefix(2).map(\.name) == ["Living room", "Hall"])
  }

  @Test func aNameThatIsTakenIsSaidAndNothingIsLost() async throws {
    let house = try await open()
    let arranging = house.model.arranging
    #expect(await arranging.save("  Reading ") == true)
    #expect(house.host.saved == ["Reading"])
    #expect(arranging.words == "Reading is saved.")
    #expect(arranging.scenes.map(\.name) == ["Evening", "Good night", "Reading"])
    house.host.arrangeFails = .refused(.conflict)
    #expect(await arranging.save("Kitchen") == false)
    #expect(
      arranging.words == "Something else at home is called “Kitchen”. Take another name.")
    #expect(await arranging.save("Dawn") == false)
    #expect(arranging.words?.hasPrefix("There is nothing to save") == true)
    #expect(await arranging.rename(scene("Evening", house), to: "Good night") == false)
    #expect(arranging.words == "Something else at home has this name. Take another one.")
  }

  @Test func aSceneThatIsRemovedIsGone() async throws {
    let house = try await open()
    await house.model.arranging.remove(scene("Evening", house))
    #expect(house.model.arranging.scenes.map(\.name) == ["Good night"])
    #expect(house.model.arranging.words == "Evening is removed.")
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func check(
    _ view: some View, _ name: String, _ size: DynamicTypeSize, _ width: CGFloat,
    hasField: Bool = false
  ) {
    let largest = size == .large ? "" : "-largest"
    let problems = LookPicture.check(
      view, name + largest, width: width, size: size, hasField: hasField)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func model() -> RoomsModel {
    let house = SampleHouse.arranged()
    let model = RoomsModel(
      host: StandInHouse(house.view), clock: HeldClock(), calendar: greenwich,
      now: { SampleHouse.now })
    model.show(house.view)
    return model
  }

  @Test(arguments: Self.sizes) func thePageWithScenes(size: DynamicTypeSize) {
    let width: CGFloat = Size.target == Size.touch ? 393 : 1000
    check(
      RoomsList(model: model()).padding(.bottom, Space.xl), "rooms-scenes", size, width)
  }

  @Test(arguments: Self.sizes) func roomsAndScenes(size: DynamicTypeSize) {
    let width: CGFloat = Size.target == Size.touch ? 393 : Size.Mac.connected.width
    let model = model()
    let (scenes, groups) = (model.arranging.scenes, model.arranging.groups)
    let open: [String?] = [
      nil, scenes.first { $0.name == "Evening" }?.id, groups.first { $0.name == "Downstairs" }?.id,
    ]
    for (name, id) in zip(["arrange", "arrange-scene", "arrange-group"], open) {
      check(
        RoomsArrange(model: model, opened: id).content.padding(.bottom, Space.xl), name, size,
        width, hasField: true)
    }
    check(
      RoomsArrange(model: model, opened: model.rooms[1].id).content.padding(.bottom, Space.xl),
      "arrange-room", size, width, hasField: true)
  }
}
