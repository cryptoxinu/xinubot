import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// Which network is home, asked once for each, and signed by one tap (R-464).
@MainActor @Suite struct HomeQuestionTests {
  private static func network(
    _ asks: HouseNetwork.Asks, passing: Bool? = nil, since: Millis = SampleHouse.evening
  ) -> HouseNetwork {
    HouseNetwork(
      mark: "the-mark", link: .wifi, since: since, asks: asks, passing: passing)
  }

  private func open(_ network: HouseNetwork, _ house: SampleHouse = SampleHouse()) async throws
    -> Followed
  {
    var house = house
    house.change {
      $0.place = network.asks == .first ? .unknown("unknown") : .away
      $0.network = network
    }
    let followed = Followed(house)
    try await followed.start()
    return followed
  }

  @Test func discoveryOffPointsToConnections() async throws {
    var sample = SampleHouse()
    sample.change { $0.discoveryOff = true }
    let house = Followed(sample)
    try await house.start()
    let adding = AddingModel(rooms: house.model)
    #expect(adding.sentence.contains("off") && adding.sentence.contains("Connections"))
    await adding.listen()
    #expect(!adding.isListening)
  }

  @Test func onlyTheNetworkShownIsForgotten() async throws {
    let house = try await open(Self.network(.first))
    let network = try #require(house.model.network)
    house.model.saysHome(network)
    try await eventually("it is home") { house.model.view?.place == .here }
    house.model.forgetHome(network.mark)
    try await eventually("it is forgotten") { house.model.network?.asks == .no }
    #expect(house.model.view?.homeMark == nil)
  }

  /// A new installation: the first search asks, and after the yes it searches.
  @Test func theFirstSearchAsksAndTheYesIsSignedByOneTap() async throws {
    let house = try await open(Self.network(.first))
    let adding = AddingModel(rooms: house.model)
    await adding.listen()
    #expect(!adding.isListening, "nothing is looked for before the yes")
    let network = try #require(house.model.network)
    house.model.saysHome(network)
    #expect(house.model.isSayingHome)
    try await eventually("it is home") { house.model.view?.place == .here }
    #expect(house.host.homes == [network] && house.model.network == nil)
    #expect(house.model.homeProblem == nil && !house.model.isSayingHome)
    let search = Task { await adding.listen() }
    try await eventually("it searches") { adding.isListening }
    search.cancel()
  }

  @Test func aNoIsATapAndLeavesAWayToSayYes() async throws {
    let house = try await open(Self.network(.changed), .design())
    let network = try #require(house.model.network)
    house.model.saysNoHome(network)
    try await eventually("nobody asks") { house.model.network?.asks == .no }
    #expect(house.host.noHomes == [network] && house.host.homes.isEmpty)
    house.model.saysHome(try #require(house.model.network))
    try await eventually("it is home") { house.model.network == nil }
  }

  @Test func whatDidNotGoThroughIsSaid() async throws {
    let house = try await open(Self.network(.changed), .design())
    let network = try #require(house.model.network)
    func says(_ words: String?) async throws {
      let before = house.host.reads
      house.model.saysHome(network)
      try await eventually("it ended") {
        !house.model.isSayingHome && house.host.reads > before
      }
      #expect(house.model.homeProblem == words)
    }
    house.host.homeFails = .refused(.conflict)
    try await says(HomeWords.otherNetwork)
    house.host.homeFails = .noWord
    try await says(HomeWords.noWord)
    // They closed the face: nothing went wrong.
    (house.host.homeFails, house.host.signs) = (nil, false)
    try await says(nil)
    house.host.canApprove = false
    house.model.saysHome(network)
    #expect(house.model.homeProblem == HouseWords.cannotSign && !house.model.isSayingHome)
    #expect(house.host.homes.isEmpty)
  }

  /// What was so before the link broke is no question of now.
  @Test func anOldHouseAsksNothing() async throws {
    let house = try await open(Self.network(.changed), .design())
    #expect(house.model.network != nil)
    house.model.grewOld()
    #expect(house.model.network == nil)
  }

  @Test func theWordsAreThoseOfTheMoment() {
    let day = 86_400_000
    let first = Self.network(.first)
    #expect(HomeWords.question(first) == "Is the server Mac at your home right now?")
    #expect(HomeWords.facts(first, evening).first == "It has been on Wi-Fi since 19:10.")
    #expect(
      [HomeWords.yes(first), HomeWords.no(first)] == [
        "Yes, this is home", "No, it is somewhere else",
      ])
    let changed = Self.network(.changed, since: SampleHouse.evening - 3 * day)
    #expect(HomeWords.question(changed) == "Is this your new home?")
    #expect(
      HomeWords.facts(changed, evening) == [
        "The server has been on another network since Monday at 19:10."
      ])
    #expect([HomeWords.yes(changed), HomeWords.no(changed)] == ["Yes", "No, just away"])
    // R-628, point 9: they hear that they will be asked again after the connection breaks, and why.
    for asks in [HouseNetwork.Asks.first, .changed] {
      let passing = Self.network(asks, passing: true)
      #expect(HomeWords.question(passing) == "Is the server Mac at your home right now?")
      let said = HomeWords.facts(passing, evening).last ?? ""
      #expect(said.contains("does not say which one it is"))
      #expect(said.contains("until the connection breaks, and then I ask again"))
    }
    #expect(evening.since(SampleHouse.evening - day) == "yesterday at 19:10")
    #expect(evening.since(SampleHouse.evening - 40 * day) == "16 Jan")
  }
}
