import Foundation
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

@testable import Look
@testable import XinuCards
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

  @Test func theVerifiedPictureIsVisibleBeforeSaveWithoutAnotherLoad() async throws {
    let (demo, workspace, _, editor) = try await opened("mara")
    let source = DemoPictures.photo(1, width: 96, height: 80, type: .png)
    let jpeg = DemoPictures.photo(2, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    await demo.daemon.turn { daemon in
      daemon.keep(jpeg)
      daemon.beside = { method, path, _ in
        guard method == "POST", path == "/bot-pictures" else { return nil }
        return try JSONEncoder().encode(BlobAnswer(sha256: digest, size: jpeg.count))
      }
    }
    let choice = BotPictureChoice()
    choice.choose(PickedItem(PickedFile(data: source, name: "Mine.png", type: .png)))
    #expect(choice.preparing && !editor.settings.isChanged)
    var firstFrame: Avatar?
    try await choice.prepare(in: workspace) { picture in
      editor.picture = picture
      #expect(choice.preparing && choice.preview?.digest == picture)
      firstFrame = Avatar(editor.face, preview: choice.preview)
    }
    #expect(!choice.preparing && editor.settings.isChanged && editor.picture == digest)

    // Render the first frame with no workspace loader. The source photo differs from the helper's JPEG.
    let face = editor.face
    let avatar = try #require(firstFrame)
    #expect(avatar.pictureToLoad == nil)
    func pixels(_ view: some View) throws -> Data {
      let frame = view.environment(\.avatarsHoldStill, true).dynamicTypeSize(.large)
      let image = try #require(ImageRenderer(content: frame).whole)
      return try #require(image.dataProvider?.data as Data?)
    }
    let expected = try #require(await Compat.picture(jpeg, longest: 828))
    let shown = try pixels(avatar)
    let verified = try pixels(Avatar(face, preview: (digest, expected)))
    let fallback = try pixels(Avatar(face))
    #expect(shown == verified && shown != fallback)

    choice.choose(PickedItem(PickedFile(data: Data(), name: "Bad.jpg", type: .jpeg)))
    await #expect(throws: PickedItem.Unreadable.self) {
      try await choice.prepare(in: workspace) { editor.picture = $0 }
    }
    #expect(!choice.preparing && choice.preview?.digest == digest && editor.picture == digest)
    editor.picture = sha256Hex("another device")
    #expect(Avatar(editor.face, preview: choice.preview).pictureToLoad == editor.picture)
    editor.picture = nil
    let removed = try pixels(Avatar(editor.face, preview: choice.preview))
    #expect(removed == fallback)
  }

  @Test func choosingTheSamePictureAfterUndoOffersSaveWithoutChangingTheFile() async throws {
    let (demo, workspace, _, editor) = try await opened("mara")
    let path = HomePath.settings("mara")
    let jpeg = DemoPictures.photo(2, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    // Undo restored the text, but the picture itself expired.
    let restored = "name: Mara\nlook:\n  shape: gem\n  \"picture\" : \"\(digest)\"\n"
    await demo.daemon.turn { daemon in
      daemon.home.write(path, restored, at: 1, verb: "revert")
      daemon.beside = { method, path, _ in
        guard method == "POST", path == "/bot-pictures" else { return nil }
        return try JSONEncoder().encode(BlobAnswer(sha256: digest, size: jpeg.count))
      }
    }
    await editor.read()
    let revision = try #require(editor.settings.file?.commit)
    try #require(editor.picture == digest && !editor.settings.isChanged)
    let choice = BotPictureChoice()
    choice.choose(PickedItem(PickedFile(data: jpeg, name: "Mine.jpg", type: .jpeg)))
    await demo.daemon.keep(jpeg)
    try await choice.prepare(in: workspace) { editor.picture = $0 }
    #expect(choice.preview?.digest == digest && editor.settings.isChanged)
    #expect(editor.settings.draft == restored)
    #expect(
      await demo.daemon.seen.contains { $0.method == "POST" && $0.path == "/home/file" } == false)
    #expect(await editor.settings.save())
    let sent = try #require(
      await demo.daemon.seen.last { $0.method == "POST" && $0.path == "/home/file" })
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(body["path"] == .string(path) && body["baseCommit"] == .string(revision))
    #expect(body["text"] == .string(restored))
    #expect(!editor.settings.isChanged && editor.settings.isSaved)
  }

  @Test func aReselectedPictureKeepsItsRevisionUntilTheOwnerTakesTheOtherFile() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    let path = HomePath.settings("mara")
    let digest = sha256Hex("Mara's picture")
    let original = "name: Mara\nlook:\n  picture: \(digest)\n"
    let theirs = original.replacing("Mara", with: "Marina")
    await demo.daemon.turn { $0.home.write(path, original, at: 1) }
    await editor.read()
    await demo.daemon.turn {
      $0.home.write(path, theirs, at: 2)
      $0.holdsAnswer = "/home/file"
    }
    let read = Task { await editor.settings.read() }
    try await eventually("the other version is on its way") { await demo.daemon.waiting == 1 }
    editor.picture = digest
    await demo.daemon.letGo()
    await read.value
    #expect(editor.settings.isChanged && editor.settings.draft == original)
    #expect(await !editor.settings.save())
    #expect(editor.settings.conflict?.theirs == theirs && editor.settings.isChanged)
    await editor.settings.takeTheirs()
    #expect(!editor.settings.isChanged && editor.settings.draft == theirs)
  }

  @Test(arguments: [false, true])
  func theKeptRowAndCanDoKeepTheRosterFace(gone: Bool) async throws {
    let (_, workspace, stage, _) = try await opened("mara")
    let digest = sha256Hex("Mara's picture")
    let bot = BotRecord(
      slug: "mara", name: "Mara", state: .active, primary: false, spaces: ["personal"],
      look: BotLook(shape: "gem", colour: "teal", picture: digest, gone: gone))
    let roster = RosterModel(workspace: workspace)
    var content = RosterContent()
    content.bots = [bot]
    roster.take(content)
    let view = KeptView(
      id: "vw_01JZ0000000000000000000001", bot: bot.slug, space: "personal", threadId: "thr_1",
      cardId: "crd_1", name: "Trains", title: "Trains", rev: 1, keptAt: 1, changedAt: 1,
      places: ViewPlaces(pin: false, home: true, widget: false))
    let face = roster.face(of: view)
    #expect(face.picture == (gone ? nil : digest))
    let row = KeptSideRows.row(view, bot: face, now: workspace.now())
    #expect(row.title == view.name && row.bot == face)
    for task: Slug? in [nil, "fares"] {
      await stage.perform(CanDoSurface.open(face, task: task), card: nil)
      let route = try #require(stage.surface)
      #expect(route.surface == CanDoSurface.id && route.parameters["task"] == task)
      let screen = CanDoSurface.screen(route.parameters, SurfaceContext(stage: stage))
      #expect(screen.bot == face)
    }
  }

  @Test func aQuotedPictureCanBeReplacedAndRemovedWithoutChangingItsNeighbours() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    let path = HomePath.settings("mara")
    let old = String(repeating: "a", count: 64)
    let new = String(repeating: "b", count: 64)
    let line = "    \"picture\" : \"\(old)\"\n"
    let before =
      "name: Mara\n\"look\" :\n    shape: 'gem'\n" + line + "    # Mine\n    colour: teal\n"
    await demo.daemon.turn { $0.home.write(path, before, at: 1) }
    await editor.read()
    try #require(editor.picture == old)
    editor.picture = new
    #expect(editor.settings.draft == before.replacing(line, with: "    picture: \(new)\n"))
    editor.settings.putAway()
    editor.picture = nil
    #expect(editor.settings.draft == before.replacing(line, with: ""))
  }

  @Test func aCommentOnTheLookLineLeavesTheOtherFieldsAsWritten() {
    let line = "  'picture'  : 'old'\n"
    let before = "'look' : # Mine\n  shape: 'gem'\n" + line + "  colour: \"teal\"\n"
    let values: JSONObject = [
      "look": .object([
        "shape": .string("gem"), "picture": .string("old"), "colour": .string("teal"),
      ])
    ]
    #expect(
      PlainData.with(["look", "picture"], nil, in: before, values: values)
        == before.replacing(line, with: ""))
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

  // MARK: On its page, like the photo of a contact

  /// The helper's answer for whatever is chosen, and a page whose list says the bot has `look`.
  private func helper(_ demo: Demo, answers jpeg: Data) async {
    let answer = BlobAnswer(sha256: sha256Hex(jpeg), size: jpeg.count)
    await demo.daemon.turn { daemon in
      daemon.keep(jpeg)
      daemon.beside = { method, path, _ in
        guard method == "POST", path == "/bot-pictures" else { return nil }
        return try JSONEncoder().encode(answer)
      }
    }
  }

  @Test func aPictureChosenOnThePageStandsAtOnceAndTheDrawnFaceIsOneTapAway() async throws {
    let (demo, workspace, stage, _) = try await opened("mara")
    let before = "name: Mara\nlook:\n  shape: spark\n  colour: tangerine\n# Yours\n"
    await demo.daemon.turn { $0.home.write(HomePath.settings("mara"), before, at: 1) }
    let jpeg = DemoPictures.photo(2, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    await helper(demo, answers: jpeg)
    let standing = BotFace(slug: "mara", name: "Mara", shape: .spark, colour: .tangerine)
    let choice = BotPictureChoice()
    let change = BotPictureChange("mara", workspace: workspace, stage: stage)
    #expect(change.face(standing) == standing && choice.before == nil)

    choice.choose(PickedItem(PickedFile(data: jpeg, name: "Mine.jpg", type: .jpeg)))
    var written: Task<Void, Never>?
    try await choice.prepare(in: workspace) { written = change.set($0) }
    #expect(change.face(standing).picture == digest, "before the Mac has written it")
    await written?.value
    let with = await file(demo, "mara")
    #expect(
      with == before.replacing("tangerine\n", with: "tangerine\n  picture: \(digest)\n")
        && stage.problem == nil)
    #expect(change.face(standing).picture == digest, "until the list says it too")
    change.stands(digest)
    #expect(change.face(standing) == standing)

    // One tap back, and one tap to the picture again.
    let drawn = choice.swap(digest)
    #expect(drawn == nil && choice.before == digest)
    await change.set(drawn).value
    #expect(await file(demo, "mara") == before)
    #expect(change.face(standing.with(picture: digest)).picture == nil)
    #expect(choice.swap(nil) == digest && choice.before == nil)
    await change.set(digest).value
    #expect(await file(demo, "mara") == with)
  }

  /// Another device renames the bot while the picture is on its way. Both stay.
  @Test func aChangeOfTheFileFromElsewhereIsKept() async throws {
    let (demo, workspace, stage, _) = try await opened("mara")
    let digest = String(repeating: "c", count: 64)
    let theirs = await file(demo, "mara").replacing("name: Mara\n", with: "name: Marina\n")
    let change = BotPictureChange("mara", workspace: workspace, stage: stage)
    await demo.daemon.turn { $0.holdsAnswer = "/home/file" }
    let written = change.set(digest)
    try await eventually("the old file is on its way") { await demo.daemon.waiting == 1 }
    await demo.daemon.turn { $0.home.write(HomePath.settings("mara"), theirs, at: 2) }
    await demo.daemon.letGo()
    await written.value
    let now = await file(demo, "mara")
    #expect(now.contains("name: Marina\n") && now.contains("picture: \(digest)"))
    #expect(stage.problem == nil)
  }

  @Test func aPictureThatCouldNotBeWrittenDoesNotStand() async throws {
    let (demo, workspace, stage, _) = try await opened("mara")
    let change = BotPictureChange("nobody", workspace: workspace, stage: stage)
    let standing = BotFace(slug: "nobody", name: "Nobody")
    let written = change.set(String(repeating: "c", count: 64))
    #expect(change.face(standing).picture != nil)
    await written.value
    #expect(change.face(standing) == standing && stage.problem != nil)
    #expect(await file(demo, "nobody").isEmpty)
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes)
  func theFaceOnThePage(size: DynamicTypeSize) async throws {
    let (demo, workspace, _, _) = try await opened("mara")
    let jpeg = DemoPictures.photo(2, width: 256, height: 256)
    await helper(demo, answers: jpeg)
    let choice = BotPictureChoice()
    choice.choose(PickedItem(PickedFile(data: jpeg, name: "Mine.jpg", type: .jpeg)))
    try await choice.prepare(in: workspace) { _ in }
    let drawn = BotFace(slug: "mara", name: "Mara", shape: .spark, colour: .tangerine)
    let digest = sha256Hex(jpeg)
    func head(_ picture: Sha256?, _ state: AvatarState, _ choice: BotPictureChoice) -> some View {
      BotPicturePicker(
        workspace: workspace, face: drawn.with(picture: picture), state: state,
        size: Size.Avatar.page, picture: .constant(picture), choice: choice)
    }
    let page = VStack(spacing: Space.xl) {
      head(nil, .idle, BotPictureChoice())
      head(digest, .idle, choice)
      head(digest, .working, choice)
      head(digest, .needs, choice)
    }
    .frame(maxWidth: .infinity).padding(Space.page).background(Tint.canvas)
    // In a window on the Mac too: without one the system draws a yellow block where something can be dropped.
    let problems = LookPicture.check(
      page, "bot-face-\(size == .large ? "usual" : "largest")", size: size, hasField: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
