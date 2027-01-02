import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The owner's own texts: what is written is never lost, and every change has a way back.
@MainActor @Suite("phone.files") struct HomeTests {
  private func opened(
    _ path: String = HomePath.standing
  ) async throws -> (Demo, Workspace, Stage, HomeFileModel) {
    let (demo, workspace) = try await open()
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = HomeFileModel(path, workspace: workspace, stage: stage)
    await model.read()
    try #require(model.file != nil, "\(model.problem ?? "")")
    return (demo, workspace, stage, model)
  }

  @Test func aTextIsSavedAndCounted() async throws {
    let (demo, _, stage, model) = try await opened()
    #expect(model.file?.cap == 1000)
    model.body = "Answer in English."
    #expect(model.isChanged && model.count == 19, "with the end of its line")
    #expect(await model.save())
    #expect(!model.isChanged && model.isSaved && stage.problem == nil)
    #expect(await demo.daemon.home.files[HomePath.standing] == "Answer in English.\n")
    model.body = String(repeating: "é", count: 1000)
    #expect(model.isTooLong)
    #expect(await model.save() == false, "nothing too long is sent")
    #expect(await demo.daemon.home.files[HomePath.standing] == "Answer in English.\n")
  }

  /// Both versions are shown, and the owner's own stays in the field.
  @Test func somebodyElseWasFaster() async throws {
    let (demo, _, _, model) = try await opened()
    model.body = "Mine."
    await demo.daemon.turn {
      $0.home.write(HomePath.standing, "Theirs.\n", at: 1, by: "bot:poppy")
    }
    await model.read()
    #expect(model.body == "Mine.", "a read takes nothing away that was not saved")
    #expect(await model.save() == false)
    #expect(model.conflict?.theirs == "Theirs.\n")
    #expect(model.body == "Mine.")
    await model.keepMine()
    #expect(model.conflict == nil)
    #expect(await demo.daemon.home.files[HomePath.standing] == "Mine.\n")
  }

  @Test func theOtherVersionCanBeTaken() async throws {
    let (demo, _, _, model) = try await opened()
    model.body = "Mine."
    await demo.daemon.turn { $0.home.write(HomePath.standing, "Theirs.\n", at: 1) }
    await model.save()
    await model.takeTheirs()
    #expect(model.body == "Theirs." && !model.isChanged && model.conflict == nil)
  }

  @Test func typingWhileARefreshWaitsKeepsTheDraftAndItsBase() async throws {
    let (demo, _, _, model) = try await opened()
    let base = model.file?.commit
    await demo.daemon.turn {
      $0.home.write(HomePath.standing, "Theirs.\n", at: 1)
      $0.holdsAnswer = "/home/file"
    }
    let refresh = Task { await model.read() }
    try await eventually("the other text is on its way") { await demo.daemon.waiting == 1 }
    model.body = "Mine."
    await demo.daemon.letGo()
    await refresh.value
    #expect(model.body == "Mine." && model.isChanged && model.file?.commit == base)
    #expect(await model.save() == false)
    #expect(model.conflict?.theirs == "Theirs.\n")
  }

  @Test func anOlderAnswerCannotUndoANewerRefresh() async throws {
    let (demo, _, _, model) = try await opened()
    await demo.daemon.turn { $0.holdsAnswer = "/home/file" }
    let older = Task { await model.read() }
    try await eventually("the old text is on its way") { await demo.daemon.waiting == 1 }
    await demo.daemon.turn {
      $0.holdsAnswer = nil
      $0.home.write(HomePath.standing, "Newer.\n", at: 1)
    }
    await model.read()
    await demo.daemon.letGo()
    await older.value
    #expect(model.body == "Newer." && !model.isChanged)
  }

  @Test func anOlderAnswerCannotUndoASave() async throws {
    let (demo, _, _, model) = try await opened(HomePath.card("personal-friend"))
    await demo.daemon.turn { $0.holdsAnswer = "/home/file" }
    let older = Task { await model.read() }
    try await eventually("the old card is on its way") { await demo.daemon.waiting == 1 }
    await demo.daemon.turn { $0.holdsAnswer = nil }
    model.set(["features", "emoji"], to: .string("none"))
    #expect(await model.save())
    await demo.daemon.letGo()
    await older.value
    #expect(model.value("features", "emoji") == .string("none"))
    #expect(model.draft == model.file?.text && model.isSaved)
  }

  @Test func noRevertWithoutAPreviewOrWhenItWouldRemoveABot() async throws {
    let (demo, workspace, _, _) = try await opened()
    let path = HomePath.settings("poppy")
    var fields: JSONObject = [
      "changeId": .string("chg_c1"), "commit": .string("c1"), "at": .integer(1),
      "actor": .string("owner:dev"), "verb": .string("revert"), "paths": .array([.string(path)]),
    ]
    let removal = "--- \(path)\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-name: Poppy\n"
    let previews: [String?] = [nil, "", " \n", "--- a\n+++ b\n", removal]
    for back in previews {
      fields["back"] = back.map(JSONValue.string)
      let change = try JSONDecoder().decode(HomeChange.self, from: JSONEncoder().encode(fields))
      #expect(!change.canGoBack && HomeWords.stays(change) != nil)
      await #expect(throws: DaemonError.unreadable) { try await workspace.takeBack(change) }
    }
    fields["back"] = nil
    fields["stays"] = .string("remove")
    let made = try JSONDecoder().decode(HomeChange.self, from: JSONEncoder().encode(fields))
    #expect(HomeWords.stays(made)?.contains("How it works") == true)
    #expect(await demo.daemon.seen.allSatisfy { $0.path != "/home/revert" })
  }

  @Test func aHistorySaysWhoAndWhatAndComesBack() async throws {
    let (demo, workspace, _, _) = try await opened()
    var changes = try await workspace.history(of: HomePath.standing)
    #expect(
      changes.map { HomeWords.what($0) { Words.space($0) } }
        == ["You said yes to a suggestion", "You changed it", "You made it"])
    let newest = try #require(changes.first)
    #expect(newest.canGoBack && HomeWords.stays(newest) == nil)
    #expect(newest.diff?.contains("+Prices in euros.") == true)
    #expect(newest.back?.contains("-Prices in euros.") == true, "said before anything is done")
    #expect(HomeWords.stays(changes[1]) != nil && HomeWords.stays(changes[2]) != nil)
    #expect(try await workspace.takeBack(newest) != .waits("", commit: nil))
    #expect(
      await demo.daemon.home.files[HomePath.standing]
        == "Answer in English.\nNever plan anything on Thursday evenings.\n")
    changes = try await workspace.history(of: HomePath.standing)
    #expect(changes.first.map { HomeWords.what($0) { $0 } } == "You took a change back")
  }

  @Test func aDiffShowsLinesAndNotPlaces() {
    let diff =
      "--- a.md\n+++ a.md\n@@ -1,2 +1,2 @@\n one\n--- gone\n+two\n@@ -9,1 +9,1 @@\n nine\n--- /dev/null\n+++ b.md\n@@ -0,0 +1,1 @@\n+new\n\\ No newline at end of file\n"
    #expect(
      HomeWords.files(diff) == [
        .init(path: "a.md", text: " one\n--- gone\n+two\n …\n nine"),
        .init(path: "b.md", text: "+new"),
      ])
  }

  /// Beside other files a file is called by what it says and by whose it is. One without such a name keeps its path.
  @Test func aFileIsNamedInTheWordsOfTheOwner() {
    let name = { (bot: Slug) in bot == "poppy" ? "Poppy" : bot }
    for (path, words) in [
      (HomePath.profile, "About you"), (HomePath.standing, "Always"),
      (HomePath.audiences, "Who hears which voice"),
      (HomePath.soul("poppy"), "How Poppy is"),
      (HomePath.settings("poppy"), "How Poppy is set up"),
      (HomePath.memory("poppy", "personal"), "What Poppy keeps in mind in Personal"),
      (HomePath.card("work-team"), "The voice “Work Team”"),
      (HomePath.corrections("work-team"), "Corrections of the voice “Work Team”"),
    ] {
      #expect(HomeWords.title(path, name) == words, "\(path)")
    }
    for path in [
      "", "b.md", "bots/poppy", "bots/poppy/skills/tea/SKILL.md", "bots/poppy/old/SOUL.md",
      "bots/poppy/memory/personal/notes/MEMORY.md", "skills/tea/SOUL.md", "owner/voices/CARD.md",
    ] {
      #expect(HomeWords.title(path, name) == nil, "\(path)")
    }
  }

  // MARK: Voices

  @Test func aCardChangesOneHabitAndKeepsTheRest() async throws {
    let path = HomePath.card("personal-friend")
    let (demo, _, _, model) = try await opened(path)
    let before = try #require(await demo.daemon.home.files[path])
    #expect(model.value("features", "emoji") == .string("rare"))
    model.set(["features", "emoji"], to: .string("none"))
    model.set(["features", "sentence_words"], to: .array([.integer(4), .integer(12)]))
    #expect(await model.save())
    #expect(
      await demo.daemon.home.files[path]
        == before.replacing("emoji: rare", with: "emoji: none").replacing(
          "[5, 16]", with: "[4, 12]"))
  }

  @Test func whoHearsWhichVoiceIsAMapAndKeepsItsRemarks() async throws {
    let (demo, _, _, model) = try await opened(HomePath.audiences)
    var all = try #require(Audiences(model.values))
    #expect(all.space(of: "personal-friend") == "personal")
    #expect(all.audiences(of: "personal-friend") == ["friend", "family"])
    #expect(all.space(of: "owner-chat") == nil, "nobody but the owner hears it")
    all.map[2].voice = "personal-neutral"
    model.set(["map"], to: Audiences.value(all.map))
    #expect(await model.save())
    let text = try #require(await demo.daemon.home.files[HomePath.audiences])
    #expect(text.hasPrefix("# Who somebody can be to the owner"))
    #expect(text.contains("audience: family, voice: personal-neutral }"))
    #expect(Audiences(model.values) == all)
  }

  @Test func aKindOfPeopleGetsAShortNameOfItsOwn() {
    #expect(Audiences.slug("Old school friends!", among: []) == "old-school-friends")
    #expect(Audiences.slug("Café Crème", among: []) == "cafe-creme")
    #expect(Audiences.slug("Friend", among: ["friend", "friend-2"]) == "friend-3")
    #expect(Audiences.slug("!!!", among: []) == nil)
  }

  @Test func aSampleSaysThatTheOwnerWroteIt() throws {
    let file = VoiceSample.file("  ---\nHi Sam  ", .answer, to: "friend", on: "2026-04-02")
    let text = HeadedText(file)
    #expect(
      text.head
        == "channel: mail\naudience: friend\nsource: owner_written\ndate: '2026-04-02'\n")
    #expect(text.body == "---\nHi Sam\n")
    #expect(
      VoiceSample(path: "owner/voices/x/exemplars/mail-reply/a.md").title == "An answer to an email"
    )
  }

  @Test func aVoiceSaysWhatIsMissing() {
    #expect(VoiceNeeds.words(4).contains("1 more"))
    #expect(!VoiceNeeds.words(5).contains("needs"))
    #expect(VoiceNeeds.words(0).contains("nothing you wrote yet"))
  }

  @Test func theVoicesAreListedWithWhatTheyLearntFrom() async throws {
    let (demo, workspace, _, _) = try await opened()
    let model = VoicesModel(workspace)
    await model.read()
    let voices = try #require(model.voices)
    #expect(voices.map(\.slug).contains("owner-chat"))
    #expect(voices.first { $0.slug == "personal-friend" }?.samples.count == 3)
    #expect(model.name(of: "personal-friend") == "To friends")
    withExtendedLifetime(demo) {}
  }
}
