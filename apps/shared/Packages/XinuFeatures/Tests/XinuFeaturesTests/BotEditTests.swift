import Foundation
import Look
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Who a bot is, as the owner changes it, and how one leaves the list.
@MainActor @Suite("phone.bots") struct BotEditTests {
  private func opened(
    _ bot: Slug
  ) async throws -> (demo: Demo, workspace: Workspace, stage: Stage, editor: BotEditor) {
    let (demo, workspace) = try await open(.scene("quiet"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let editor = BotEditor(bot, workspace: workspace, stage: stage)
    await editor.read()
    try #require(editor.settings.file != nil && editor.detail != nil)
    return (demo, workspace, stage, editor)
  }

  private func file(_ demo: Demo, _ bot: Slug) async -> String {
    await demo.daemon.home.files[HomePath.settings(bot)] ?? ""
  }

  @Test func itsNameAndWhatItMaySendAreChangedInItsFile() async throws {
    let (demo, _, stage, editor) = try await opened("mara")
    let before = await file(demo, "mara")
    #expect(editor.text("name") == "Mara" && editor.attention == .notify)
    editor.set("name", "Mara\nof the lake, who knows a great deal about boats")
    #expect(editor.text("name").count == 40, "one line, and no longer than the Mac takes")
    editor.set("name", "Marina")
    editor.set(.card)
    #expect(await editor.settings.save() && stage.problem == nil)
    let after = await file(demo, "mara")
    #expect(
      after
        == before.replacing("name: Mara\n", with: "name: Marina\n") + "attention:\n  most: card\n",
      "every other line stays, with the remarks in it")
    #expect(editor.attention == .card)
    editor.set("name", " ")
    #expect(!editor.hasName)
  }

  /// Each text with how much of it there may be, and one for every space.
  @Test func itsTextsSayHowLongTheyAre() async throws {
    let (_, _, _, editor) = try await opened("poppy")
    #expect(
      editor.texts.map(\.path) == [
        HomePath.soul("poppy"), HomePath.memory("poppy", "personal"),
        HomePath.memory("poppy", "work"),
      ])
    #expect(editor.texts[0].line == "44 of 2,000 characters")
    #expect(editor.texts[2].title == "What it keeps in mind for Work")
  }

  @Test func theStrongerModelSaysItsPriceFirst() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    let stronger = try #require(editor.model?.stronger)
    #expect(
      BotEditWords.dearer(stronger)
        == "Claude Fable 5.2 would cost about $1.40 more on a day like the last ones.")
    await editor.takeStronger()
    #expect(editor.model?.isOwn == true && editor.model?.stronger == nil)
    let sent = try #require(await demo.daemon.seen.last { $0.path == "/models/choice" })
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["scope"] == .string("bot") && body["id"] == .string("mara"))
    #expect(
      body["choice"]
        == .object([
          "mode": .string("fixed"),
          "refs": .array([
            .object(["provider": .string("anthropic"), "model": .string("claude-fable-5-2")])
          ]),
        ]))
    await editor.takeUsual()
    #expect(editor.model?.isOwn == false)
  }

  @Test func aBotIsArchivedAndComesBack() async throws {
    let (_, workspace, stage, editor) = try await opened("mara")
    let roster = RosterModel(workspace: workspace)
    let follow = Task { await roster.follow() }
    defer { follow.cancel() }
    try await eventually("she is there") { roster.entry("mara") != nil }
    await editor.archive()
    #expect(editor.end == .archived && stage.problem == nil)
    try await eventually("she left the list") {
      roster.entry("mara") == nil && roster.archived.map(\.slug) == ["mara"]
    }
    #expect(roster.archived(matching: "  mAr ").map(\.slug) == ["mara"])
    #expect(roster.archived(matching: " ").map(\.slug) == ["mara"])
    #expect(roster.archived(matching: "Poppy").isEmpty)
    await editor.bringBack()
    #expect(editor.end == nil)
    try await eventually("she is back") {
      roster.entry("mara") != nil && roster.archived.isEmpty
    }
  }

  @Test func whatItKnewStaysForTheOthers() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    let known = await demo.daemon.memory.things.count
    let counts = try #require(editor.detail?.counts)
    #expect(BotEditWords.left(counts).contains("1 automation"))
    await editor.remove(keepKnowledge: true)
    #expect(editor.end == .removed(shared: known))
    #expect(await demo.daemon.bots.contains { $0.slug == "mara" } == false)
  }

  /// The one that is there for everything has neither way out.
  @Test func theFirstBotStays() async throws {
    let (demo, _, stage, editor) = try await opened("poppy")
    #expect(!editor.canEnd)
    await editor.archive()
    #expect(editor.end == nil && stage.problem != nil)
    #expect(await demo.daemon.bots.first { $0.slug == "poppy" }?.state == .active)
  }

  @Test func theCountsAreSaidInWords() {
    #expect(
      BotEditWords.left(.init(facts: 1, automations: 0, threads: 12))
        == "It has 1 thing it knows, no automations, and 12 talks.")
  }

  @Test func aPictureChangesOnlyItsOwnLineAndUsesTheFileRevision() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    let path = HomePath.settings("mara")
    let old = String(repeating: "a", count: 64)
    let new = String(repeating: "b", count: 64)
    let before = "name: Mara\nlook:\n  shape: gem\n  colour: teal\n  picture: \(old)\n# Yours\n"
    await demo.daemon.turn { $0.home.write(path, before, at: 1) }
    await editor.read()
    #expect(editor.face.picture == old && editor.face.shape == .gem)
    editor.set("name", "Marina")
    let renamed = before.replacing("Mara", with: "Marina")
    #expect(editor.settings.draft == renamed && editor.picture == old)
    editor.picture = new
    #expect(editor.settings.draft == renamed.replacing(old, with: new))
    #expect(await editor.settings.save())
    #expect(editor.picture == new)
    editor.picture = nil
    #expect(editor.settings.draft == renamed.replacing("  picture: \(old)\n", with: ""))
    await demo.daemon.turn { $0.home.write(path, before, at: 2) }
    #expect(await !editor.settings.save())
    #expect(editor.settings.conflict?.theirs == before)
    #expect(await file(demo, "mara") == before)
    await editor.settings.keepMine()
    #expect(editor.picture == nil && editor.settings.conflict == nil)
    #expect(await file(demo, "mara") == renamed.replacing("  picture: \(old)\n", with: ""))
  }
}
