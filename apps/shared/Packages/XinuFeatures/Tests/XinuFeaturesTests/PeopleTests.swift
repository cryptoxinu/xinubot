import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Whom the bots know, and what the owner says of them: two are one, one is two, and which voice is theirs.
@MainActor @Suite struct PeopleTests {
  private func person(
    _ id: String, _ name: String, _ addresses: [String], _ audience: Slug? = nil,
    isConfirmed: Bool = true, pin: Slug? = nil
  ) -> KnownPerson {
    KnownPerson(
      entityId: id, name: name, audience: audience,
      audienceConfirmed: isConfirmed && audience != nil,
      voicePin: pin,
      handles: addresses.map { .init(kind: $0.contains("@") ? "email" : "phone", value: $0) })
  }

  private var orla: KnownPerson {
    person("ent_orla", "Orla Quist", ["orla@quist.example", "+442079460101"], "friend")
  }
  private var studio: KnownPerson {
    person("ent_studio", "studio@quist.example", ["studio@quist.example"])
  }
  private var mara: KnownPerson {
    person(
      "ent_mara", "Mara Lind", ["mara@example.com", "mara.lind@north.example"], "family",
      pin: "personal-friend")
  }

  private func joined(_ into: KnownPerson, _ from: KnownPerson) -> [String] {
    PersonWords.afterJoining(into, from) { "“\($0)”" }
  }

  // MARK: The words

  @Test func aRowSaysHowSomebodyIsReached() {
    #expect(PersonWords.line(orla) == "orla@quist.example and 1 more")
    #expect(PersonWords.line(studio) == "studio@quist.example")
    #expect(PersonWords.line(person("ent_1", "Kim", [])) == "No address yet")
    #expect(
      PersonWords.address(.init(kind: "slack_user", value: "U0123456")) == "U0123456 on Slack")
  }

  @Test func whatTheOwnerSaidIsNotWhatABotGuesses() {
    #expect(PersonWords.kind(orla) == "You said they are a friend.")
    #expect(
      PersonWords.kind(person("ent_1", "Kim", [], "friend", isConfirmed: false))
        == "They seem to be a friend.")
    #expect(PersonWords.kind(studio) == "You have not said who they are to you.")
  }

  @Test func joiningNamesWhatWillChange() {
    #expect(
      joined(orla, studio) == [
        "They are called Orla Quist. If the name studio@quist.example comes from a better source, such as your address book, it is that one.",
        "All 3 addresses are theirs.",
        "They are a friend, as you said.",
        "You can make them two again later.",
      ])
    // An address is no name when there is one.
    #expect(joined(studio, orla).first == "They are called Orla Quist.")
    let guess = person("ent_1", "Orla Quist", [], "customer", isConfirmed: false)
    #expect(joined(studio, guess).contains("They seem to be a customer."))
    #expect(joined(guess, orla).first == "All 2 addresses are theirs.", "one name needs no word")
    #expect(
      joined(studio, mara).contains("Your bots write to them in the voice “personal-friend”."))
  }

  /// The daemon keeps neither of two answers, so the owner hears it before they say yes.
  @Test func twoAnswersOfTheOwnerDoNotGoAwayUnsaid() {
    let kinds = joined(orla, mara)
    #expect(
      kinds.contains("You said one is a friend and the other is family. Neither holds any more."))
    #expect(kinds.contains("The voice “personal-friend” is no longer theirs."))
    #expect(kinds.contains("You are asked again who they are."))
    #expect(!kinds.contains { $0.hasSuffix("as you said.") })
    var other = mara
    other.voicePin = "personal-neutral"
    let voices = joined(mara, other)
    #expect(voices.contains("Each has a voice of their own, and neither is kept."))
    #expect(voices.contains("Who they are to you no longer holds."))
  }

  @Test func splittingNamesWhoKeepsWhat() {
    let lines = PersonWords.afterSplitting(orla, [orla.handles[1]])
    #expect(lines.first == "Orla Quist keeps orla@quist.example.")
    #expect(lines.dropFirst().first == "+442079460101 goes to a person of their own.")
    #expect(PersonWords.afterSplitting(orla, []).isEmpty)
    #expect(PersonWords.afterSplitting(orla, Set(orla.handles)).isEmpty)
  }

  // MARK: Reading

  @Test func eachSpaceHasItsOwnPeople() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let model = PeopleModel(workspace, space: "personal")
    await model.read()
    #expect(model.people.map(\.name) == ["Kim", "Mara Lind", "Orla Quist", "studio@quist.example"])
    model.asked.space = "work"
    // Until the answer is here, nobody of the one space stands under the name of the other.
    #expect(!model.isKnown)
    await model.read()
    #expect(model.isKnown && model.people.map(\.name) == ["Tom Barr"])
  }

  @Test func aSearchFindsNamesAndNumbers() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let model = PeopleModel(workspace, space: "personal")
    model.asked.words = " orla "
    await model.read()
    #expect(model.isSearch && model.people.map(\.entityId) == ["ent_orla"])
    // Its plus is not read as a space on the way.
    model.asked.words = "+442079460101"
    await model.read()
    #expect(model.people.map(\.entityId) == ["ent_orla"])
  }

  // MARK: Changing

  private func opened(_ id: String) async throws -> (Demo, PersonModel) {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    let model = PersonModel(id, in: "personal", workspace)
    await model.read()
    #expect(model.person?.entityId == id)
    return (demo, model)
  }

  private func sent(_ act: String, _ demo: Demo) async throws -> JSONObject {
    let last = await demo.daemon.seen.last { $0.method == "POST" && $0.path.hasSuffix("/\(act)") }
    return try JSONDecoder().decode(JSONObject.self, from: try #require(last?.body))
  }

  @Test func twoBecomeOneAndTwoAgain() async throws {
    let (demo, model) = try await opened("ent_orla")
    model.step = .joining(studio)
    try await model.join()
    #expect(try await sent("merge", demo)["from"] == .string("ent_studio"))
    #expect(model.step == .looking && model.done == .joined)
    #expect(model.person?.handles.count == 3 && model.person?.name == "Orla Quist")

    let theirs = try #require(model.person?.handles.last)
    model.step = .splitting([])
    #expect(!model.canSplit)
    model.toggle(theirs)
    #expect(model.canSplit)
    try await model.split()
    #expect(
      try await sent("split", demo)["handles"] == .array([.string("studio@quist.example")]))
    // The same person as before comes back, and the page shows who is left.
    guard case .split(let other) = model.done else {
      Issue.record("nobody came out of it")
      return
    }
    #expect(other.entityId == "ent_studio")
    #expect(model.person?.handles.count == 2 && model.step == .looking)
  }

  @Test func neitherNoAddressNorAllOfThemMakeTwo() async throws {
    let (demo, model) = try await opened("ent_orla")
    model.step = .splitting([])
    try await model.split()
    for handle in try #require(model.person).handles { model.toggle(handle) }
    #expect(!model.canSplit)
    try await model.split()
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/split") })
    #expect(model.done == nil)
  }

  @Test func aVoiceIsPinnedAndCleared() async throws {
    let (demo, model) = try await opened("ent_orla")
    try await model.pin("personal-neutral")
    #expect(model.person?.voicePin == "personal-neutral")
    #expect(try await sent("voice", demo)["voice"] == .string("personal-neutral"))
    try await model.pin(nil)
    #expect(model.person?.voicePin == nil)
    // Nothing is not the same as no word about it: the route wants to hear it.
    #expect(try await sent("voice", demo)["voice"] == .null)
  }

  /// The daemon refuses a voice of another space, so none is offered. That of the talks with the owner is for nobody else.
  @Test func onlyVoicesOfTheSpaceAreOffered() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let voices = VoicesModel(workspace)
    await voices.read()
    let all = try #require(voices.voices)
    let offered = PersonModel.offered(
      all, voices.audiences, in: "personal", but: "personal-friend"
    ).map(\.slug)
    #expect(offered.contains("personal-neutral"))
    for slug in ["owner-chat", "work-team", "work-neutral", "personal-friend"] {
      #expect(!offered.contains(slug), "\(slug)")
    }
    #expect(PersonModel.offered(all, nil, in: "personal", but: nil).isEmpty)
  }

  /// The two were joined elsewhere, or the answer got lost: the page does not ask for it once more.
  @Test func whatHappenedAlreadyIsNotAskedAgain() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let model = PersonModel("ent_orla", in: "personal", workspace)
    let elsewhere = PersonModel("ent_orla", in: "personal", workspace)
    await model.read()
    await elsewhere.read()
    model.step = .joining(studio)
    elsewhere.step = .joining(studio)
    try await elsewhere.join()
    await model.read()
    #expect(model.step == .looking && model.person?.handles.count == 3)
  }

  @Test func withoutTheMacNothingChanges() async throws {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    let model = PersonModel("ent_orla", in: "personal", workspace)
    await model.read()
    await demo.daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("away") { !workspace.link.isLive }
    model.step = .joining(studio)
    await #expect(throws: (any Error).self) { try await model.join() }
    // What was read stays readable, and what the owner was about to do stays open.
    #expect(model.person?.handles.count == 2 && model.done == nil && !model.isBusy)
    #expect(model.step == .joining(studio))
    #expect(await demo.daemon.people.persons["personal"]?.count == 4)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func looks(
    _ view: some View, _ name: String, _ size: DynamicTypeSize, hasMenu: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasMenu: hasMenu)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func theListLooksAsDrawn(size: DynamicTypeSize) {
    looks(PeopleRows(people: [mara, orla, studio]) { _ in }, "persons-list", size)
  }

  @Test(arguments: Self.sizes) func aPersonLooksAsDrawn(size: DynamicTypeSize) {
    let record = PersonRecord(person: mara, voice: "To friends", offered: [], isIdle: true) { _ in }
    looks(record, "persons-one", size, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func joiningLooksAsDrawn(size: DynamicTypeSize) {
    looks(JoinWords(into: orla, from: mara) { _ in "To friends" }, "persons-join", size)
  }

  @Test(arguments: Self.sizes) func splittingLooksAsDrawn(size: DynamicTypeSize) {
    looks(
      SplitWords(person: orla, picked: [orla.handles[1]]) { _ in }, "persons-split", size)
  }
}
