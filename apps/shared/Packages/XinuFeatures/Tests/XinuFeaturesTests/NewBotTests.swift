import Foundation
import ImageIO
import Look
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The way to a new bot: from a wish over the signature to a talk with it.
@MainActor @Suite struct NewBotTests {
  private static let starters = FakeBots().starters

  private func starter(_ slug: Slug) throws -> StarterBot {
    try #require(Self.starters.first { $0.slug == slug })
  }

  private func pantry() -> Maker.Wish {
    var wish = Maker.Wish()
    (wish.name, wish.job) = ("Pantry", "Plan dinners for the week.\nNo fish.")
    return wish
  }

  private func sheet(_ body: OwnerBody, _ workspace: Workspace) async -> SigningModel {
    let model = SigningModel(SigningItem(request: .owner(body), card: nil), workspace: workspace) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    return model
  }

  // MARK: What is signed

  /// As `textOfNew` of the daemon writes it, with every kind of file that a folder can hold.
  private static func text(more: String = "") -> String {
    """
    A new bot: pantry
    Its name: Pantry
    bot_permission pantry.spaces: not set -> ["personal","work"] (loosens)
    bot_permission pantry.tools.allow: not set -> ["mail","bot_admin.read","bot_admin.create","mcp:x"] (loosens)

    --- /dev/null
    +++ bots/pantry/BOT.yaml
    @@ -0,0 +1,4 @@
    +name: Pantry
    +look:
    +  shape: gem
    +  colour: teal
    --- /dev/null
    +++ bots/pantry/SOUL.md
    @@ -0,0 +1,3 @@
    +Plan dinners.
    +
    +--- /dev/null
    --- /dev/null
    +++ bots/pantry/automations/weekly/automation.json
    @@ -0,0 +1,1 @@
    +{}
    --- /dev/null
    +++ bots/pantry/memory/personal/MEMORY.md
    \(more)
    """
  }

  @Test func theWordsComeOutOfTheSignedText() throws {
    let bot = try #require(NewBotText(Self.text()))
    #expect(bot.slug == "pantry" && bot.name == "Pantry" && bot.spaces == ["personal", "work"])
    #expect(bot.job == "Plan dinners.\n\n--- /dev/null")
    #expect(bot.shape == "gem" && bot.colour == "teal" && bot.routines == ["weekly"])
    #expect(bot.brings.isEmpty && bot.settings.isEmpty && NewBotWords.also(bot) == nil)
    #expect(NewBotWords.routines(bot.routines) == "“weekly”, switched off")
    #expect(NewBotWords.spaces(bot.spaces) == "Personal and Work")
    #expect(
      NewBotWords.tools(bot.tools) == "Your mail, making and changing bots, and the connection “x”")
    #expect(NewBotWords.tools([]) == "Nothing yet")
  }

  @Test func aTaskAndItsOtherFilesAreShownSeparately() throws {
    let files = """
      --- /dev/null
      +++ bots/pantry/skills/dinner/SKILL.md
      @@ -0,0 +1,1 @@
      +Plan a meal.
      --- /dev/null
      +++ bots/pantry/skills/dinner/examples/menu.md
      @@ -0,0 +1,1 @@
      +Soup and bread.
      """
    let bot = try #require(NewBotText(Self.text(more: files)))
    #expect(bot.brings.map(\.kind) == [.skill, .file])
    #expect(bot.brings.map(\.text) == ["Plan a meal.", "Soup and bread."])
    #expect(NewBotWords.also(bot) == "This bot also brings 1 way of doing something and 1 file.")
    #expect(
      bot.brings.map(NewBotWords.name) == [
        "How it does something: dinner", "A file for “dinner”: examples/menu.md",
      ])
    let other = files.replacing("SKILL.md", with: "menu.md")
    let extras = try #require(NewBotText(Self.text(more: other)))
    #expect(extras.brings.map(\.kind) == [.file, .file])
  }

  /// What the plain words do not tell is said to be there. A text that cannot be read whole gets no words of ours.
  @Test func nothingInTheTextIsPassedOver() throws {
    let note = "--- /dev/null\n+++ bots/pantry/notes/old.md\n@@ -0,0 +1,1 @@\n+Hello\n"
    let more = try #require(NewBotText(Self.text(more: note)))
    let brought = try #require(more.brings.first)
    #expect(more.brings.count == 1)
    #expect(brought.kind == .note && brought.name == "old" && brought.text == "Hello")
    #expect(NewBotWords.also(more) == "This bot also brings 1 note.")
    // A setting that no word of ours tells stands there as it was written.
    let odd = Self.text().replacing("+1,4", with: "+1,5")
      .replacing("+  colour: teal\n", with: "+  colour: teal\n+mode: auto\n")
    #expect(try #require(NewBotText(odd)).settings == ["mode: auto"])
    #expect(NewBotText(Self.text(more: "bot_permission pantry.mode: ask -> auto")) == nil)
    #expect(NewBotText(Self.text().replacing("+1,3", with: "+1,2")) == nil)
    #expect(NewBotText(Self.text().replacing("pantry.spaces", with: "poppy.spaces")) == nil)
    #expect(NewBotText(Samples.diff) == nil)
  }

  // MARK: The way

  @Test func onlyThePictureFromTheHelperIsOfferedAndSigned() async throws {
    let (demo, workspace) = try await open()
    let source = DemoPictures.photo(1, width: 300, height: 200, type: .png)
    let cleaned = DemoPictures.photo(2, width: 64, height: 64)
    let digest = sha256Hex(cleaned)
    await demo.daemon.turn { daemon in
      daemon.keep(cleaned)
      daemon.beside = { method, path, _ in
        guard method == "POST", path == "/bot-pictures" else { return nil }
        return try JSONEncoder().encode(BlobAnswer(sha256: digest, size: cleaned.count))
      }
    }
    let item = PickedItem(PickedFile(data: source, name: "Mine.png", type: .png))
    var wish = pantry()
    wish.picture = try await BotPicture.prepare(item, in: workspace)
    let seen = await demo.daemon.seen
    let upload = try #require(seen.last { $0.path == "/blobs" })
    let request = try #require(seen.last { $0.path == "/bot-pictures" })
    let fields = try JSONDecoder().decode(BotPictureRequest.self, from: request.body)
    #expect(!fields.clientOpId.isEmpty && fields.blob == sha256Hex(upload.body))
    #expect(upload.body != source && fields.blob != digest)
    let jpeg = try #require(CGImageSourceCreateWithData(upload.body as CFData, nil))
    #expect(CGImageSourceGetType(jpeg) as String? == UTType.jpeg.identifier)
    let notes = try #require(CGImageSourceCopyPropertiesAtIndex(jpeg, 0, nil) as? [CFString: Any])
    #expect(notes[kCGImagePropertyGPSDictionary] == nil)
    #expect(upload.body.range(of: Data(DemoPictures.takenAt.utf8)) == nil)
    #expect(wish.picture == digest && wish.look.picture == digest)
    #expect(seen.contains { $0.path == "/blobs/\(digest)" })
    let model = NewBotModel(workspace)
    let body = try #require(await model.ask(for: wish, from: nil))
    let preview = await sheet(body, workspace)
    #expect(preview.newBot?.picture == digest && preview.botPicture != nil && preview.canSign)
    await preview.sign()
    let bot = try #require(await demo.daemon.bots.first { $0.slug == "pantry" })
    #expect(BotFace(bot).picture == digest)
  }

  @Test func aMissingOrSubstitutedPictureCannotBeSigned() async throws {
    let (demo, workspace) = try await open()
    let model = NewBotModel(workspace)
    var wish = pantry()
    let digest = sha256Hex("missing")
    wish.picture = digest
    let body = try #require(await model.ask(for: wish, from: nil))
    #expect(await sheet(body, workspace).canSign == false)
    await demo.daemon.keep(DemoPictures.photo(3, width: 64, height: 64), as: digest)
    #expect(await sheet(body, workspace).canSign == false)
    wish.picture = nil
    let changed = try #require(await model.ask(for: wish, from: nil))
    #expect(body != changed)
    #expect(await sheet(changed, workspace).canSign)
  }

  /// A device that did not choose the picture gets it from the change on the card alone.
  @Test func theCardLoadsItsSignedPictureWithoutALocalUpload() async throws {
    let (demo, workspace) = try await open()
    let jpeg = DemoPictures.photo(3, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    await demo.daemon.keep(jpeg)
    var wish = pantry()
    wish.picture = digest
    let body = try #require(await NewBotModel(workspace).ask(for: wish, from: nil))
    let proposal = try #require(await demo.daemon.newBots.waiting)
    let cards = await demo.daemon.cards
    let card = try #require(
      cards.first {
        if case .proposal(let suggestion) = $0.body { return suggestion.proposalId == proposal.id }
        return false
      })
    let model = SigningModel(SigningItem(request: .owner(body), card: card), workspace: workspace) {
    }
    await model.load()
    model.end(of: model.reading, isVisible: true)
    #expect(model.newBot?.picture == digest && model.botPicture != nil && model.canSign)
    #expect(await demo.daemon.seen.contains { $0.path == "/blobs/\(digest)" })
  }

  @Test func onlyTheLookInTheSignedSettingsNamesThePicture() throws {
    let digest = sha256Hex("picture")
    let text = Self.text().replacing("+1,4", with: "+1,7")
      .replacing("+look:", with: "+other:\n+  picture: elsewhere\n+look:\n+  picture: '\(digest)'")
    let shown = try #require(NewBotText(text))
    #expect(shown.picture == digest && shown.settings == ["other:", "  picture: elsewhere"])
    #expect(NewBotText(text.replacing(digest, with: "https://example.com")) == nil)
    #expect(NewBotText(text.replacing("+other:", with: "+look:")) == nil)
  }

  @Test func aFileThatOnlyClaimsToBeAPictureNeverLeaves() async throws {
    let (demo, workspace) = try await open()
    let item = PickedItem(PickedFile(data: Data("not a photo".utf8), name: "Mine.jpg", type: .jpeg))
    await #expect(throws: PickedItem.Unreadable.self) {
      try await BotPicture.prepare(item, in: workspace)
    }
    #expect(await !demo.daemon.seen.contains { $0.path == "/blobs" || $0.path == "/bot-pictures" })
  }

  @Test func aPictureTooLargeToDrawIsRefusedBeforeUpload() async throws {
    var data = DemoPictures.clearPNG(width: 4, height: 4)
    data.count = 20_000_001
    await #expect(throws: WorkspaceError.tooLarge) { try await Preparation.botPicture(data) }
  }

  @Test func aWishBecomesABotThatOneTalksTo() async throws {
    let (demo, workspace) = try await open()
    let model = NewBotModel(workspace)
    let body = try #require(await model.ask(for: pantry(), from: nil))
    #expect(model.problem == nil && !model.isBusy)
    #expect(await !demo.daemon.bots.contains { $0.name == "Pantry" })

    let sheet = await sheet(body, workspace)
    let shown = try #require(sheet.newBot)
    #expect(shown.name == "Pantry" && shown.job == "Plan dinners for the week.\nNo fish.")
    #expect(sheet.canSign)
    await sheet.sign()
    #expect(sheet.problem == nil)
    #expect(demo.vault.state.withLock { $0.prompts }.last == "Make this bot")

    guard case .thread(let thread) = await model.finish() else {
      Issue.record("no talk with the new bot")
      return
    }
    let talk = try #require(await demo.daemon.threads.first { $0.id == thread })
    #expect(talk.bot == "pantry" && talk.space == "personal")
    // It is done once. Another sheet that closes on this page opens nothing.
    #expect(await model.finish() == nil)
  }

  @Test func aStarterNeedsNoWords() async throws {
    let (demo, workspace) = try await open()
    let travel = try starter("travel")
    let wish = NewBotModel.wish(from: travel, bots: [])
    #expect(wish.name == "Travel" && wish.shape == .drop && wish.spaces == ["personal"])
    let model = NewBotModel(workspace)
    let body = try #require(await model.ask(for: wish, from: travel))
    let sent = await demo.daemon.newBots.waiting
    #expect(sent?.diff.contains("+# Travel") == true)
    #expect(await sheet(body, workspace).newBot?.routines.count == 1)
  }

  @Test func aNameThatIsThereGetsANumber() throws {
    let bots = ["Travel", "TRAVEL 2"].map { BotFace(slug: "x", name: $0) }
    #expect(NewBotModel.wish(from: try starter("travel"), bots: bots).name == "Travel 3")
  }

  @Test func aNameInUseLeadsToAFreeOne() async throws {
    let (demo, workspace) = try await open()
    let there = try #require(await demo.daemon.bots.first)
    var wish = pantry()
    wish.name = there.name
    let model = NewBotModel(workspace)
    #expect(await model.ask(for: wish, from: nil) == nil)
    let problem = try #require(model.problem)
    #expect(problem.name == "\(there.name) 2" && problem.wish == wish)
    wish.name = try #require(problem.name)
    #expect(await model.ask(for: wish, from: nil) != nil)
    #expect(model.problem == nil)
  }

  /// "Not now" makes nothing, says so, and the same wish can be signed after all.
  @Test func withoutASignatureThereIsNoBot() async throws {
    let (demo, workspace) = try await open()
    let model = NewBotModel(workspace)
    let first = try #require(await model.ask(for: pantry(), from: nil))
    #expect(await model.finish() == nil)
    #expect(model.problem?.words.hasPrefix("Not made yet.") == true)
    #expect(await !demo.daemon.bots.contains { $0.name == "Pantry" })
    #expect(await model.ask(for: pantry(), from: nil) == first)
    // Another wish is another bot, and takes the place of the first.
    var other = pantry()
    other.job = "Water the plants."
    let second = await model.ask(for: other, from: nil)
    #expect(second != nil && second != first)
    #expect(await sheet(first, workspace).canSign == false)
  }

  @Test func withoutTheMacNothingIsAsked() async throws {
    let (demo, workspace) = try await open()
    await demo.daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("away") { !workspace.link.isLive }
    let model = NewBotModel(workspace)
    #expect(await model.ask(for: pantry(), from: nil) == nil)
    #expect(model.problem != nil && !model.isBusy)
    #expect(await demo.daemon.newBots.waiting == nil)
  }

  /// The text that is signed is the one that the Mac shows, and no other.
  @Test func anotherTextIsNotSigned() async throws {
    let (_, workspace) = try await open()
    let model = NewBotModel(workspace)
    guard case .proposal(var asked)? = await model.ask(for: pantry(), from: nil) else {
      Issue.record("nothing to sign")
      return
    }
    asked.diffDigest = sha256Hex("another text")
    #expect(await sheet(.proposal(asked), workspace).canSign == false)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func check(_ view: some View, _ name: String, _ size: DynamicTypeSize) {
    let problems = LookPicture.check(
      view, "\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func theStartersLookAsDrawn(size: DynamicTypeSize) {
    check(
      StarterRows(starters: Self.starters, bots: [BotFace(slug: "travel", name: "Travel")]) { _ in }
        .padding(.vertical, Space.l), "new-bot", size)
  }

  @Test(arguments: Self.sizes) func theSheetLooksAsDrawn(size: DynamicTypeSize) throws {
    let bot = try #require(NewBotText(Self.text()))
    check(NewBotToSign(bot: bot, change: Self.text()).padding(Space.l), "new-bot-sign", size)
  }

  @Test(arguments: Self.sizes) func whatItBringsLooksAsDrawn(size: DynamicTypeSize) throws {
    let text = Self.text(
      more: "--- /dev/null\n+++ bots/pantry/notes/old.md\n@@ -0,0 +1,1 @@\n+Hello\n")
    let bot = try #require(NewBotText(text))
    check(NewBotToSign(bot: bot, change: text).padding(Space.l), "new-bot-sign-more", size)
  }
}
