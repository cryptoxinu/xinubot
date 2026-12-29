import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Whom the bots know, and what the owner says of them: two are one, one is two, and which voice is theirs.
@MainActor @Suite struct PeopleTests {
  private func person(
    _ id: String, _ name: String, _ addresses: [String], _ audience: Slug? = nil,
    isConfirmed: Bool = true, pin: Slug? = nil, from: EntityNameSource? = nil
  ) -> KnownPerson {
    KnownPerson(
      entityId: id, name: name, audience: audience,
      audienceConfirmed: isConfirmed && audience != nil,
      voicePin: pin,
      handles: addresses.map { .init(kind: $0.contains("@") ? "email" : "phone", value: $0) },
      nameFrom: from)
  }

  private var orla: KnownPerson {
    person(
      "ent_orla", "Orla Quist", ["orla@quist.example", "+442079460101"], "friend",
      from: .addressBook)
  }
  private var studio: KnownPerson {
    person("ent_studio", "studio@quist.example", ["studio@quist.example"], from: .message)
  }
  private var mara: KnownPerson {
    person(
      "ent_mara", "Mara Lind", ["mara@example.com", "mara.lind@north.example"], "family",
      pin: "personal-friend", from: .owner)
  }

  /// `from` as the daemon sends them to whoever looks at somebody else.
  private func beside(
    _ from: KnownPerson, _ name: String, _ because: EntityJoined.Because
  ) -> KnownPerson {
    var from = from
    from.joined = EntityJoined(name: name, because: because)
    return from
  }

  private func readVoices() async throws -> VoicesModel {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let voices = VoicesModel(workspace)
    await voices.read()
    _ = try #require(voices.audiences)
    return voices
  }

  private func joined(_ into: KnownPerson, _ from: KnownPerson, _ voices: VoicesModel) -> [String] {
    PersonWords.afterJoining(into, from, defaultVoice: voices.audiences?.defaults["personal"]) {
      voices.name(of: $0)
    }
  }

  // MARK: The words

  @Test func anAddressInPlaceOfANameIsShownOnlyOnce() {
    #expect(PersonWords.name(studio) == "studio@quist.example")
    #expect(PersonWords.line(studio) == "No name yet")
    var more = studio
    more.handles.append(orla.handles[1])
    #expect(PersonWords.line(more) == "+442079460101")
  }

  @Test func detailAndJoinListOnlyAddressesBelowTheHeading() {
    #expect(studio.addressesBelowName.isEmpty)
    #expect(orla.addressesBelowName == orla.handles)
    var record = studio
    record.handles.insert(orla.handles[1], at: 0)
    #expect(record.addressesBelowName == [orla.handles[1]])
    #expect(record.handles.count == 2, "both addresses remain available to split")
    record.name = orla.handles[1].value
    #expect(record.addressesBelowName == studio.handles)
  }

  @Test func aSlackAddressInTheHeadingKeepsItsKindAndIsNotRepeated() {
    for (kind, value, title) in [
      ("slack_user", "U0123456", "U0123456 on Slack"),
      ("slack_conversation", "C0123456", "The Slack talk C0123456"),
    ] {
      var record = person("ent_slack", value, [])
      record.handles = [.init(kind: kind, value: value, accountId: "team")]
      #expect(PersonWords.name(record) == title)
      #expect(PersonWords.line(record) == "No name yet")
      record.handles.insert(orla.handles[0], at: 0)
      #expect(PersonWords.line(record) == "orla@quist.example")
      #expect(record.addressesBelowName == [orla.handles[0]])
    }
  }

  @Test func joiningTwoAddressesDoesNotRepeatTheOneThatStays() {
    let other = person("ent_office", "office@quist.example", ["office@quist.example"])
    let lines = PersonWords.afterJoining(
      studio, beside(other, other.name, .address), defaultVoice: nil, voice: Words.space)
    #expect(lines.first == "The address at the top of the second entry stays as the name.")
    #expect(!lines.joined().contains(other.name))
  }

  @Test func aJoinExplainsWhichChoicesAreClearedAndNamesTheDefault() async throws {
    let voices = try await readVoices()
    let lines = joined(orla, beside(mara, "Mara Lind", .source), voices)
    #expect(lines.contains("Joining clears both relationships (“Friends” and “Family”)."))
    #expect(lines.contains("Your voice choice, “To friends”, will be cleared."))
    #expect(lines.contains("After that your bots usually write to them in “Everybody else”."))
    #expect(!lines.joined().contains("personal-"))
    let work = PersonWords.afterJoining(
      orla, mara, defaultVoice: voices.audiences?.defaults["work"]
    ) {
      voices.name(of: $0)
    }
    #expect(work.contains("After that your bots usually write to them in “Work, everybody else”."))
    let unknown = PersonWords.afterJoining(orla, mara, defaultVoice: nil) { voices.name(of: $0) }
    #expect(unknown.contains("After that your bots usually write to them in the default voice."))
  }

  @Test func aSplitShowsTheVoiceNameForEachPerson() async throws {
    let voices = try await readVoices()
    let desk = person(
      "ent_desk", "Quist Studio", ["+442079460101"], "customer", pin: "personal-neutral")
    let lines = split(part(desk), from: part(mara), voices: voices)
    #expect(lines[0].hasSuffix("You chose the voice “To friends” for them."))
    #expect(
      lines[1]
        == "Quist Studio has +442079460101. You said they are a customer. You chose the voice “Everybody else” for them."
    )
    #expect(!lines.joined().contains("personal-"))
  }

  /// As `daemon/src/voices/resolve.ts` picks one: the conversation, the person, who they are, the default of the space.
  @Test func thePageSaysWhichVoiceIsReallyUsed() {
    func said(_ person: KnownPerson, _ name: String? = "Everybody else") -> String {
      PersonWords.voice(person, defaultVoice: name)
    }
    #expect(said(mara).contains("One conversation can have a choice of its own."))
    #expect(said(mara).contains("the most formal of their voices"))
    #expect(said(orla) == "The usual voice goes with who they are to you.")
    #expect(said(studio) == "That is “Everybody else”, until it is known who they are to you.")
    #expect(!said(studio, nil).contains("“"), "nothing is named that this device has not read")
  }

  @Test func aRowSaysHowSomebodyIsReached() {
    #expect(PersonWords.line(orla) == "orla@quist.example and 1 more")
    #expect(PersonWords.line(studio) == "No name yet")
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

  @Test func aNameSaysWhereItComesFrom() {
    let said: [(EntityNameSource?, String)] = [
      (.owner, "You gave this name."), (.addressBook, "The name comes from your address book."),
      (.bot, "A bot has read this name."), (.message, "The name comes from a message."),
      (nil, "Where the name comes from is not known."),
      (.unknown("later"), "Where the name comes from is not known."),
    ]
    for (from, words) in said {
      #expect(PersonWords.source(person("ent_1", "Kim", [], from: from)) == words)
    }
    #expect(PersonWords.source(studio) == "There is no name yet, only an address.")
    #expect(
      PersonWords.line(KnownOther(entityId: "ent_2", kind: "org", name: "Quist", nameFrom: .owner))
        == "Organisation. You gave this name.")
    #expect(
      PersonWords.line(KnownOther(entityId: "ent_3", kind: "place", name: "Market"))
        == "Place. Where the name comes from is not known.")
  }

  @Test func anAddressSaysWhereItComesFromAndThatItHasLeftTheAddressBook() {
    func handle(_ from: EntityNameSource?, old: Bool? = nil) -> KnownPerson.Handle {
      .init(kind: "email", value: "kim@post.example", from: from, old: old)
    }
    let said: [(EntityNameSource?, String?)] = [
      (.owner, "You gave this address."), (.addressBook, "From your address book."),
      (.bot, "A bot has read this address."), (.message, "From a message."),
      (nil, nil), (.unknown("later"), nil),
    ]
    for (from, words) in said { #expect(PersonWords.about(handle(from)) == words) }
    #expect(PersonWords.about(handle(.message, old: true)) == "No longer in your address book.")
    #expect(PersonWords.marked(handle(.addressBook)) == "kim@post.example")
    #expect(
      PersonWords.marked(handle(nil, old: true))
        == "kim@post.example (no longer in your address book)")
    var bare = person("ent_1", "kim@post.example", [])
    bare.handles = [handle(.message)]
    #expect(
      PersonWords.source(bare) == "There is no name yet, only an address. From a message.")
  }

  @Test func anAddressThatBothHaveCountsOnceWhereverItComesFrom() {
    var other = person("ent_1", orla.name, [])
    other.handles = [
      .init(kind: "email", value: "orla@quist.example", from: .message, old: true)
    ]
    let lines = PersonWords.afterJoining(orla, other, defaultVoice: nil, voice: Words.space)
    #expect(lines.first == "Both addresses are theirs.")
  }

  /// The daemon decides which name stands. The page says it, and why.
  @Test func joiningSaysWhichNameStandsAndWhy() {
    func first(_ into: KnownPerson, _ from: KnownPerson) -> String? {
      PersonWords.afterJoining(into, from, defaultVoice: nil, voice: Words.space).first
    }
    #expect(
      first(orla, beside(mara, "Mara Lind", .source))
        == "Mara Lind stays because you gave this name. The other name comes from your address book."
    )
    #expect(
      first(mara, beside(orla, "Mara Lind", .source))
        == "Mara Lind stays because you gave this name. The other name comes from your address book."
    )
    #expect(
      first(studio, beside(orla, "Orla Quist", .address))
        == "They are called Orla Quist. The other name is only an address.")
    let kim = person("ent_1", "Kim", [])
    let lee = person("ent_2", "Kim Lee", [])
    #expect(
      first(kim, beside(lee, "Kim", .first))
        == "They are called Kim. Where the two names come from is not known, so the first one stays."
    )
    #expect(
      first(kim, beside(orla, "Orla Quist", .source))
        == "They are called Orla Quist. This name comes from your address book, and where the other one comes from is not known."
    )
    let anna = person("ent_3", "Anna", [], from: .addressBook)
    #expect(
      first(orla, beside(anna, "Orla Quist", .first))
        == "They are called Orla Quist. Both names come from your address book, so the first one stays."
    )
    // An older daemon says nothing of it, and one of the names has changed since the other answer came.
    #expect(first(orla, mara) == "Which of the two names stays is not known.")
    #expect(
      first(orla, beside(mara, "Orla", .first)) == "Which of the two names stays is not known.")
  }

  /// An "@" makes a name of the owner no less a name. An address of theirs is none, whoever wrote it.
  @Test func aNameOfTheOwnerIsNoAddress() async throws {
    let voices = try await readVoices()
    #expect(!person("ent_1", "Kim @ Harbour", [], from: .owner).isNameless)
    #expect(person("ent_1", "Kim @ Harbour", [], from: .message).isNameless)
    #expect(person("ent_1", "k@post.example", ["k@post.example"], from: .owner).isNameless)
    // Which of two such names stands is a question, and nothing is said before the answer.
    var other = orla
    other.nameFrom = .owner
    #expect(
      !joined(mara, beside(other, "Mara Lind", .bothGiven), voices).contains {
        $0.contains("called")
      })
  }

  @Test func joiningNamesWhatWillChange() async throws {
    let voices = try await readVoices()
    #expect(
      joined(orla, beside(studio, "Orla Quist", .source), voices) == [
        "They are called Orla Quist. This name comes from your address book, and that counts for more than a message.",
        "All 3 addresses are theirs.",
        "They are a friend, as you said.",
        "You can make them two again later.",
      ])
    let guess = person("ent_1", "Orla Quist", [], "customer", isConfirmed: false)
    #expect(joined(studio, guess, voices).contains("They seem to be a customer."))
    #expect(
      joined(guess, orla, voices).first == "Both addresses are theirs.", "one name needs no word")
    #expect(
      joined(studio, mara, voices).contains("The voice you chose, “To friends”, stays."))
  }

  /// The daemon keeps neither of two answers, so the owner hears it before they say yes.
  @Test func twoAnswersOfTheOwnerDoNotGoAwayUnsaid() async throws {
    let names = try await readVoices()
    let kinds = joined(orla, mara, names)
    #expect(kinds.contains("Joining clears both relationships (“Friends” and “Family”)."))
    #expect(kinds.contains("Your voice choice, “To friends”, will be cleared."))
    #expect(kinds.contains("Your bots may ask who this person is to you."))
    #expect(!kinds.contains { $0.hasSuffix("as you said.") })
    let other = person(
      "ent_lind", "M. Lind", ["lind@example.com"], "family", pin: "personal-neutral",
      from: .message)
    #expect(mara.entityId != other.entityId)
    let voices = joined(mara, beside(other, mara.name, .source), names)
    #expect(
      voices.contains("Both voice choices will be cleared (“To friends” and “Everybody else”)."))
    #expect(voices.contains("Joining clears the relationship “Family”."))
    #expect(voices.contains("After that your bots usually write to them in “Everybody else”."))
  }

  private func part(_ person: KnownPerson, isNew: Bool = false) -> EntityPart {
    EntityPart(
      entityId: isNew ? nil : person.entityId, name: person.name,
      audience: person.audience.map(Nullable.value) ?? .null,
      audienceConfirmed: person.audienceConfirmed,
      voicePin: person.voicePin.map(Nullable.value) ?? .null,
      handles: person.handles.map { EntityHandle(kind: $0.kind, value: $0.value) })
  }

  private func split(_ picked: EntityPart, from rest: EntityPart, voices: VoicesModel) -> [String] {
    PersonWords.afterSplitting(EntityParts(picked: picked, rest: rest)) { voices.name(of: $0) }
  }

  @Test(arguments: [true, false]) func aFormerNameIsTakenOnlyWhenPicked(onPickedSide: Bool) {
    var other = part(studio)
    other.formerName = "Orla Quist"
    let parts =
      onPickedSide
      ? EntityParts(picked: other, rest: part(mara))
      : EntityParts(picked: part(mara), rest: other)
    let question = PersonModel.Question(picked: parts.picked.handles.map(\.value), state: "shown")
    var preview = PersonModel.Preview(of: question, parts: parts)
    let index = onPickedSide ? 1 : 0
    #expect(preview.former == other)
    #expect(preview.fields["useFormerName"] == nil)
    #expect(
      PersonWords.afterSplitting(parts) { $0 }[index].hasPrefix(
        "You’ll find this person under studio@quist.example."))
    preview.usesFormerName.toggle()
    #expect(preview.fields["useFormerName"] == .string("Orla Quist"))
    let lines = PersonWords.afterSplitting(parts, useFormerName: preview.usesFormerName) { $0 }
    #expect(lines[index].hasPrefix("Orla Quist has studio@quist.example."))
  }

  @Test func splittingSaysWhatEachWillHave() async throws {
    let voices = try await readVoices()
    let apart = "Your bots keep the two apart from then on."
    #expect(
      split(part(mara), from: part(orla), voices: voices) == [
        "Orla Quist has orla@quist.example and +442079460101. You said they are a friend.",
        "Mara Lind has mara@example.com and mara.lind@north.example. You said they are family. You chose the voice “To friends” for them.",
        apart,
      ])
    let new = person("", "Orla Quist", ["+442079460101"])
    #expect(
      split(part(new, isNew: true), from: part(orla), voices: voices)[1]
        == "+442079460101 goes to a new person, also called Orla Quist. You have not said who they are to you."
    )
    var unsure = part(orla)
    unsure.isUnsure = true
    #expect(
      split(part(mara), from: unsure, voices: voices)[0].hasSuffix(
        "What they were before the two became one was not written down and cannot be given back."))
    // A Mac of before does not say it, so nothing is promised.
    #expect(
      PersonWords.afterSplitting(nil) { $0 } == [
        "What each of the two will have, your Mac can say here after an update.", apart,
      ])
  }

  // MARK: Reading

  @Test func eachSpaceHasItsOwnPeople() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let model = PeopleModel(workspace, space: "personal")
    await model.read()
    #expect(model.people.map(\.name) == ["Kim", "Mara Lind", "Orla Quist", "studio@quist.example"])
    model.asked.space = "work"
    #expect(model.others.map(\.name) == ["Harbour Market", "Quist Pottery"])
    // Until the answer is here, nobody of the one space stands under the name of the other.
    #expect(!model.isKnown)
    await model.read()
    #expect(model.isKnown && model.people.map(\.name) == ["Tom Barr"] && model.others.isEmpty)
  }

  @Test func aSearchFindsOrganisationsAndPlacesToo() async throws {
    let (_, workspace) = try await XinuFeaturesTests.open()
    let model = PeopleModel(workspace, space: "personal")
    model.asked.words = "quist"
    await model.read()
    #expect(model.people.map(\.entityId) == ["ent_orla", "ent_studio"])
    #expect(model.others.map(\.entityId) == ["ent_pottery"])
    #expect(model.others.first?.kind == "org" && model.others.first?.nameFrom == .owner)
  }

  /// Whoever is picked says already which name stands, and the merge then keeps that one.
  @Test func theNameThatWasSaidIsTheNameAfterIt() async throws {
    let (_, model) = try await opened("ent_orla")
    let (_, workspace) = try await XinuFeaturesTests.open()
    let others = PeopleModel(workspace, space: "personal", into: "ent_orla")
    await others.read()
    #expect(others.people.first { $0.entityId == "ent_orla" }?.joined == nil)
    let mara = try #require(others.people.first { $0.entityId == "ent_mara" })
    #expect(mara.joined == EntityJoined(name: "Mara Lind", because: .source))
    model.step = .joining(self.mara)
    await model.read()
    // What was picked without it is read anew before the yes.
    guard case .joining(let read) = model.step else {
      Issue.record("the question is gone")
      return
    }
    #expect(read.joined == mara.joined)
    try await model.join()
    #expect(model.person?.name == "Mara Lind" && model.person?.nameFrom == .owner)
  }

  /// A phone can be newer than its Mac, and the owner can still say who somebody else is.
  @Test func aMacOfBeforeIsAskedWithoutTheNewWord() async throws {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    await demo.daemon.turn { $0.people.knowsInto = false }
    let others = PeopleModel(workspace, space: "personal", into: "ent_orla")
    await others.read()
    #expect(others.problem == nil && others.isAnswered)
    #expect(others.people.contains { $0.entityId == "ent_mara" && $0.joined == nil })
    let model = PersonModel("ent_orla", in: "personal", workspace)
    await model.read()
    model.step = .joining(studio)
    await model.read()
    #expect(model.problem == nil && model.canJoin)
    withExtendedLifetime(demo) {}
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
    let (demo, _, model) = try await openedBeside(id)
    return (demo, model)
  }

  /// With the way to others of the same daemon.
  private func openedBeside(_ id: String) async throws -> (Demo, Workspace, PersonModel) {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    let model = PersonModel(id, in: "personal", workspace)
    await model.read()
    #expect(model.person?.entityId == id)
    return (demo, workspace, model)
  }

  private func known(_ id: String, _ workspace: Workspace) async throws -> KnownPerson {
    let read = try await PeopleModel.person(id, in: "personal", workspace)
    return try #require(read.list.people.first)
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

    let theirs = try #require(model.person?.shares.last)
    model.step = .splitting([])
    #expect(!model.canSplit)
    model.toggle(theirs)
    // Not before the owner could read what comes of it.
    #expect(!model.canSplit)
    await model.readPreview()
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

  /// The owner gave both of them their names, so they say which one stands before anything is done.
  @Test(arguments: ["ent_orla", "ent_mara"]) func ofTwoGivenNamesTheOwnerPicksOne(
    kept: EntityId
  ) async throws {
    let (demo, workspace, model) = try await openedBeside("ent_orla")
    await demo.daemon.turn { daemon in
      let all = daemon.people.persons["personal"] ?? []
      for index in all.indices where all[index].entityId == "ent_orla" {
        daemon.people.persons["personal"]?[index].nameFrom = .owner
      }
    }
    await model.read()
    model.step = .joining(try await known("ent_mara", workspace))
    await model.read()
    #expect(!model.canJoin && model.keptName == nil)
    try await model.join()
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/merge") })
    model.keepName(of: kept)
    #expect(model.canJoin && model.keptName == kept)
    try await model.join()
    let isTheirs = kept == "ent_mara"
    #expect(try await sent("merge", demo)["name"] == .string(isTheirs ? "from" : "into"))
    #expect(model.person?.name == (isTheirs ? "Mara Lind" : "Orla Quist"))
  }

  @Test func neitherNoAddressNorAllOfThemMakeTwo() async throws {
    let (demo, model) = try await opened("ent_orla")
    model.step = .splitting([])
    try await model.split()
    for handle in try #require(model.person).shares { model.toggle(handle) }
    await model.readPreview()
    #expect(!model.canSplit)
    try await model.split()
    #expect(await !demo.daemon.seen.contains { $0.path.hasSuffix("/split") })
    #expect(model.done == nil)
  }

  /// Their last address went to somebody else. They are picked by name, and the Mac is told their id.
  @Test func whoeverHasNoAddressIsPickedByName() async throws {
    let (demo, workspace, model) = try await openedBeside("ent_orla")
    await demo.daemon.turn { daemon in
      daemon.people.persons["personal"]?[0].handles = [.init("orla@quist.example")]
      daemon.people.persons["personal"]?[0].withoutAddress = [
        EntityBare(entityId: "ent_lost", name: "Tilda Moor")
      ]
    }
    await model.read()
    let shares = try #require(model.person?.shares)
    #expect(shares.map(PersonWords.share) == ["orla@quist.example", "Tilda Moor"])
    #expect(shares.compactMap(PersonWords.about).last == "No address any more.")
    model.step = .splitting([])
    model.toggle(shares[1])
    await model.readPreview()
    let parts = try #require(model.preview?.parts)
    #expect(
      PersonWords.afterSplitting(parts) { $0 }[1]
        == "Tilda Moor has no address. You have not said who they are to you.")
    try await model.split()
    #expect(try await sent("split", demo)["handles"] == .array([.string("ent_lost")]))
    #expect(model.person?.shares.count == 1 && model.step == .looking)
    withExtendedLifetime(workspace) {}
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

  /// Whichever of the two the owner picks, each has again what they had, and it is what the page said before.
  @Test(arguments: [true, false]) func aSplitGivesBothBack(picksTheirs: Bool) async throws {
    let (_, workspace, model) = try await openedBeside("ent_orla")
    let before = try #require(model.person)
    model.step = .joining(try await known("ent_mara", workspace))
    try await model.join()
    #expect(model.person?.audience == nil && model.person?.voicePin == nil)

    let own = Set(before.shares)
    let all = Set(try #require(model.person).shares)
    model.step = .splitting(picksTheirs ? all.subtracting(own) : own)
    await model.readPreview()
    let parts = try #require(model.preview?.parts)
    #expect(parts.picked.entityId == (picksTheirs ? "ent_mara" : "ent_orla"))
    try await model.split()
    guard case .split(let other) = model.done, let now = model.person else {
      Issue.record("nobody came out of it")
      return
    }
    #expect(now.entityId == "ent_orla" && now.audience == "friend" && now.voicePin == nil)
    #expect(now.audienceConfirmed && now.handles == before.handles)
    #expect(other.entityId == "ent_mara" && other.audience == "family")
    #expect(other.voicePin == "personal-friend")
    let said = [part(now), part(other)]
    #expect((picksTheirs ? [parts.rest, parts.picked] : [parts.picked, parts.rest]) == said)
  }

  @Test func aRefreshDoesNotReportARejectedEdit() async throws {
    let (demo, workspace, model) = try await openedBeside("ent_orla")
    model.step = .joining(try await known("ent_studio", workspace))
    await demo.daemon.turn { $0.people.persons["personal"]?[0].voicePin = "personal-neutral" }
    await model.read()
    #expect(model.notice == .refreshed)
    #expect(
      model.notice?.words
        == "These details changed. Check the names, addresses and voice before you continue."
    )
    #expect(model.person?.voicePin == "personal-neutral" && model.done == nil)
  }

  /// Somebody else has said something of them since the page was read: nothing is done, and the owner sees them as they are.
  @Test func whoHasChangedIsShownAndNothingIsDone() async throws {
    let (demo, workspace, model) = try await openedBeside("ent_orla")
    func elsewhere(_ voice: Slug) async {
      await demo.daemon.turn { $0.people.persons["personal"]?[0].voicePin = voice }
    }
    model.step = .joining(try await known("ent_studio", workspace))
    await elsewhere("personal-neutral")
    try await model.join()
    #expect(model.notice == .notSaved && model.done == nil && !model.isBusy)
    #expect(
      model.notice?.words
        == "Your edit was not saved because the details changed. Check the names, addresses and voice before trying again."
    )
    #expect(model.person?.voicePin == "personal-neutral" && model.person?.handles.count == 2)
    guard case .joining(let other) = model.step else {
      Issue.record("the owner cannot decide again")
      return
    }
    #expect(other.entityId == "ent_studio")

    await elsewhere("personal-friend")
    model.step = .looking
    #expect(model.notice == nil)
    try await model.pin(nil)
    #expect(model.notice == .notSaved && model.person?.voicePin == "personal-friend")

    model.step = .splitting([try #require(model.person).shares[1]])
    await model.readPreview()
    await elsewhere("personal-neutral")
    try await model.split()
    // What each will have is read again, for these are others.
    #expect(model.notice == .notSaved && model.done == nil && model.canSplit)
    #expect(model.preview?.parts?.rest.voicePin == .value("personal-neutral"))
    try await model.split()
    #expect(model.notice == nil && model.person?.handles.count == 1)
  }

  @Test func whoWasJoinedToAnotherMeanwhileIsShownAsThatOne() async throws {
    let (_, workspace, model) = try await openedBeside("ent_orla")
    let elsewhere = PersonModel("ent_mara", in: "personal", workspace)
    await elsewhere.read()
    let studio = try await known("ent_studio", workspace)
    model.step = .joining(studio)
    elsewhere.step = .joining(studio)
    try await elsewhere.join()
    try await model.join()
    guard model.notice == .notSaved, case .joining(let other) = model.step else {
      Issue.record("the owner has not seen whom they would join now")
      return
    }
    #expect(other.entityId == "ent_mara" && other.handles.count == 3)
    #expect(model.person?.handles.count == 2)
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

  // MARK: Removals

  @MainActor private struct Page {
    let host = HarnessHost()
    let asked: PeopleModel.Asked

    init(_ words: String = "", into: EntityId? = nil) {
      asked = PeopleModel.Asked(space: "personal", words: words, into: into)
    }

    func has(_ people: [KnownPerson], for other: PeopleModel.Asked? = nil) throws {
      host.answers[(other ?? asked).path] = try JSONEncoder().encode(
        PeopleAnswer(people: people, others: []))
    }
  }

  private func called(_ name: String) -> KnownPerson {
    var person = orla
    (person.name, person.state) = (name, name)
    return person
  }

  /// The answer left the Mac before the removal, and it is here after it.
  @Test func anAnswerOfBeforeARemovalIsNotShown() async throws {
    let page = Page()
    try page.has([called("Orla of before")])
    let new = try JSONEncoder().encode(PeopleAnswer(people: [called("Orla")], others: []))
    let model = PeopleModel(page.host, space: "personal")
    page.host.whenRead = { [host = page.host] path in
      guard host.purges == 0 else { return }
      (host.purges, host.answers[path]) = (1, new)
    }
    await model.read()
    #expect(model.people.map(\.name) == ["Orla"])

    model.asked.words = "Orl"
    page.host.purges = 2
    #expect(!model.isKnown && model.people.isEmpty, "what was read before goes at once")
    model.letGo()
    #expect(model.asked.words.isEmpty, "and so does what was half typed")
  }

  @Test func whatTheOwnerWasAboutToDoGoesWithARemoval() async throws {
    let page = Page("ent_orla")
    let other = PeopleModel.Asked(space: "personal", words: "ent_studio", into: "ent_orla")
    try page.has([called("Orla")])
    try page.has([studio], for: other)
    let model = PersonModel("ent_orla", in: "personal", page.host)
    await model.read()
    model.step = .joining(studio)
    page.host.whenRead = { [host = page.host] path in
      if path == other.path, host.purges == 0 { host.purges = 1 }
    }
    await model.read()
    #expect(model.step == .looking && model.person == nil && model.notice == nil)
    await model.read()
    #expect(model.person?.name == "Orla")
    model.step = .splitting([orla.shares[1]])
    page.host.purges = 2
    #expect(model.person == nil && !model.canChange && model.question == nil)
    await model.read()
    #expect(model.step == .looking && model.person?.name == "Orla")
  }

  /// It is done all the same, and the page says how things are after it.
  @Test func theAnswerToAnActCanBeOfBeforeARemovalToo() async throws {
    let page = Page("ent_orla")
    try page.has([called("Orla")])
    let model = PersonModel("ent_orla", in: "personal", page.host)
    await model.read()
    page.host.answer = try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(called("Orla of before")))
    page.host.whenAsked = { [host = page.host] in host.purges = 1 }
    await #expect(throws: CancellationError.self) { try await model.pin("personal-neutral") }
    #expect(page.host.sentNow.count == 1)
    #expect(model.person?.name == "Orla" && !model.isBusy)
  }

  @Test func whileNobodyKnowsOfARemovalNobodyIsShown() async throws {
    let page = Page()
    try page.has([orla])
    let model = PeopleModel(page.host, space: "personal")
    await model.read()
    let before = page.host.readings()
    page.host.isUnsure = true
    #expect(!model.isKnown && model.people.isEmpty)
    let unsure = page.host.readings()
    // There was none, but the log was jumped over, so the page reads again.
    (page.host.isUnsure, page.host.jumps) = (false, 1)
    #expect(model.people.map(\.entityId) == ["ent_orla"])
    #expect(Set([before, unsure, page.host.readings()]).count == 3)
  }

  @Test func theVoicesGoWithARemovalAndComeAnew() async throws {
    let (demo, workspace) = try await XinuFeaturesTests.open()
    let model = VoicesModel(workspace)
    await model.read()
    #expect(model.voices?.isEmpty == false && model.audiences != nil)
    let before = workspace.purges
    let purge = PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: ["rec_1"], seqs: [], proof: Proof(keyId: "k", sig: "s"))
    await demo.daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("told") { workspace.purges == before + 1 }
    #expect(model.voices == nil && model.audiences == nil)
    #expect(model.name(of: "personal-friend") != "To friends")
    // Nothing of it stays in the memory, although nobody has read anew.
    model.letGo()
    #expect(model.held == nil)
    await model.read()
    #expect(model.name(of: "personal-friend") == "To friends")
    withExtendedLifetime(demo) {}
  }

  // MARK: Copies

  /// Until the Mac answers the page shows how it was last, and changes nothing by it.
  @Test func nothingIsChangedByACopy() async throws {
    let page = Page("ent_orla")
    try page.has([called("Orla")])
    await PersonModel("ent_orla", in: "personal", page.host).read()
    let model = PersonModel("ent_orla", in: "personal", page.host)
    await model.showCopy()
    #expect(model.person?.name == "Orla" && !model.canChange)
    try await model.pin("personal-neutral")
    model.step = .joining(studio)
    try await model.join()
    model.step = .splitting([orla.shares[1]])
    await model.readPreview()
    try await model.split()
    #expect(page.host.sentNow.isEmpty)
    model.step = .looking
    await model.read()
    #expect(model.canChange)
  }

  @Test func theWholeListIsKeptAndNoSearch() async throws {
    let page = Page()
    let search = PeopleModel.Asked(space: "personal", words: "stu")
    try page.has([orla, studio])
    try page.has([studio], for: search)
    let first = PeopleModel(page.host, space: "personal")
    await first.read()
    first.asked.words = "stu"
    await first.read()
    #expect(first.people.map(\.entityId) == ["ent_studio"])

    let next = PeopleModel(page.host, space: "personal")
    await next.showCopy()
    #expect(next.people.map(\.entityId) == ["ent_orla", "ent_studio"])
    #expect(next.isKnown && !next.isAnswered, "a copy is no answer")
    let other = PeopleModel(page.host, space: "work")
    await other.showCopy()
    #expect(!other.isKnown)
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

  @Test(arguments: Self.sizes) func organisationsAndPlacesLookAsDrawn(size: DynamicTypeSize) {
    let others = [
      KnownOther(entityId: "ent_market", kind: "place", name: "Harbour Market"),
      KnownOther(entityId: "ent_pottery", kind: "org", name: "Quist Pottery", nameFrom: .owner),
    ]
    looks(OtherRows(others: others), "persons-others", size)
  }

  @Test(arguments: Self.sizes) func aPersonLooksAsDrawn(size: DynamicTypeSize) {
    let record = PersonRecord(
      person: mara, voice: "To friends", defaultVoice: "Everybody else", offered: [], isIdle: true
    ) { _ in }
    looks(record, "persons-one", size, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func somebodyOfWhomNothingIsSaidLooksAsDrawn(size: DynamicTypeSize) {
    let record = PersonRecord(
      person: studio, voice: nil, defaultVoice: "Everybody else", offered: [], isIdle: true
    ) { _ in }
    looks(record, "persons-unsaid", size, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func joiningLooksAsDrawn(size: DynamicTypeSize) async throws {
    let voices = try await readVoices()
    looks(
      JoinWords(
        into: orla, from: beside(mara, "Mara Lind", .source),
        defaultVoice: voices.audiences?.defaults["personal"], voice: { voices.name(of: $0) }),
      "persons-join", size)
  }

  @Test(arguments: Self.sizes) func pickingANameLooksAsDrawn(size: DynamicTypeSize) async throws {
    let other = beside(mara, "Orla Quist", .bothGiven)
    let voices = try await readVoices()
    looks(
      JoinWords(
        into: orla, from: other, defaultVoice: voices.audiences?.defaults["personal"],
        voice: { voices.name(of: $0) }, kept: mara.entityId),
      "persons-join-names", size)
  }

  @Test(arguments: Self.sizes) func splittingLooksAsDrawn(size: DynamicTypeSize) async throws {
    let voices = try await readVoices()
    let stays = person("ent_orla", "Orla Quist", ["orla@quist.example"], "friend")
    let goes = person(
      "ent_desk", "Quist Studio", ["+442079460101"], "customer", pin: "personal-neutral")
    let after = split(part(goes), from: part(stays), voices: voices)
    looks(
      SplitWords(person: orla, picked: [orla.shares[1]], after: after, toggle: { _ in }),
      "persons-split",
      size)
  }

  @Test(arguments: Self.sizes) func aFormerNameLooksAsDrawn(size: DynamicTypeSize) {
    var joined = mara
    joined.handles.append(studio.handles[0])
    var address = part(studio)
    address.formerName = orla.name
    let parts = EntityParts(picked: address, rest: part(mara))
    let question = PersonModel.Question(picked: [address.name], state: "shown")
    looks(
      SplitWords(
        person: joined, picked: [studio.shares[0]],
        after: PersonWords.afterSplitting(parts) { _ in "To friends" },
        preview: .init(of: question, parts: parts), toggleName: {}, toggle: { _ in }),
      "persons-former", size)
  }

  @Test(arguments: Self.sizes) func aChangeLooksAsDrawn(size: DynamicTypeSize) {
    looks(PersonChanged(notice: .notSaved), "persons-changed", size)
  }
}
