import Foundation
import ImageIO
import Look
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore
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
  private static func text(
    job: String = "Plan dinners for the week.", tools: String = #"["calendar","reminders"]"#,
    more: String = ""
  ) -> String {
    let lines = job.components(separatedBy: "\n")
    return """
      A new bot: pantry
      Its name: Pantry
      bot_permission pantry.spaces: not set -> ["personal","work"] (loosens)
      bot_permission pantry.tools.allow: not set -> \(tools) (loosens)

      --- /dev/null
      +++ bots/pantry/BOT.yaml
      @@ -0,0 +1,4 @@
      +name: Pantry
      +look:
      +  shape: gem
      +  colour: teal
      --- /dev/null
      +++ bots/pantry/SOUL.md
      @@ -0,0 +1,\(lines.count) @@
      +\(lines.joined(separator: "\n+"))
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
    let text = Self.text(tools: #"["mail","bot_admin.read","bot_admin.create","mcp:x"]"#)
    let bot = try #require(NewBotText(text))
    #expect(bot.slug == "pantry" && bot.name == "Pantry" && bot.spaces == ["personal", "work"])
    #expect(bot.job == "Plan dinners for the week.")
    #expect(bot.shape == "gem" && bot.colour == "teal" && bot.routines == ["weekly"])
    #expect(bot.brings.isEmpty && bot.settings.isEmpty && NewBotWords.also(bot) == nil)
    #expect(NewBotWords.routines(bot.routines) == "“weekly”, switched off")
    #expect(NewBotWords.spaces(bot.spaces) == "Personal and Work")
    #expect(
      NewBotWords.tools(bot.tools) == "Your mail, making and changing bots, and the connection “x”")
    #expect(NewBotWords.tools([]) == "Nothing yet")
  }

  @Test func whatWasSaidOfItStandsBesideWhatIsOnlyAssumed() throws {
    let lines = [
      "What it is for: you said: “dinners”", "Whom it writes to: assumed: nobody but you",
    ]
    let listed = lines.joined(separator: "\n· ")
    let talk = "What you said of it, and what is only assumed:\n· \(listed)\n\n"
    let text = Self.text().replacing("(loosens)\n\n", with: "(loosens)\n\n\(talk)")
    let bot = try #require(NewBotText(text))
    #expect(bot.talk == lines && bot.job == "Plan dinners for the week.")
    #expect(try #require(NewBotText(Self.text())).talk.isEmpty)
    // A line that is none of ours leaves no plain words for the rest.
    #expect(NewBotText(text.replacing("· Whom", with: "Whom")) == nil)
  }

  @Test func aFileHeaderInTheJobIsStillPartOfTheJob() throws {
    let job = "Plan dinners.\n\n--- /dev/null"
    let text = Self.text(job: job)
    let bot = try #require(NewBotText(text))
    #expect(bot.job == job && bot.routines == ["weekly"])
    #expect(NewBotText(text.replacing("+1,3", with: "+1,2")) == nil)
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

  private static func text(look: [String]) -> String {
    text().replacing("+1,4", with: "+1,\(1 + look.count)")
      .replacing(
        "+look:\n+  shape: gem\n+  colour: teal",
        with: look.map { "+\($0)" }.joined(separator: "\n"))
  }

  private func cardSheet(_ text: String, blob: Sha256? = nil, in workspace: Workspace)
    -> SigningModel
  {
    let card = Samples().card(
      .proposal(ProposalCard(proposalId: "prp_1", diff: text, diffBlob: blob)))
    let request = OwnerProposal(
      expiresAt: 0, epoch: 1, deviceId: "", nonce: "", proposalId: "prp_1",
      diffDigest: sha256Hex(text), confirmReplace: false)
    return SigningModel(
      SigningItem(request: .owner(.proposal(request)), card: card), workspace: workspace
    ) {}
  }

  /// The daemon keeps the header and file counts on the card and puts the whole folder in a blob.
  private static func largeImport(picture: Sha256? = nil) -> (whole: String, summary: String) {
    let head = """
      A new bot: pantry
      Its name: Pantry
      bot_permission pantry.spaces: not set -> ["personal"] (loosens)
      bot_permission pantry.tools.allow: not set -> []


      """
    let count = picture == nil ? 1 : 3
    let look = picture.map { "+look:\n+  picture: \($0)\n" } ?? ""
    let note = String(repeating: "Café menu. ", count: 3_000)
    let whole =
      head + """
        --- /dev/null
        +++ bots/pantry/BOT.yaml
        @@ -0,0 +1,\(count) @@
        +name: Pantry
        \(look)--- /dev/null
        +++ bots/pantry/SOUL.md
        @@ -0,0 +1,1 @@
        +Plan dinners.
        --- /dev/null
        +++ bots/pantry/notes/menu.md
        @@ -0,0 +1,1 @@
        +\(note)

        """
    let summary =
      head + """
        bots/pantry/BOT.yaml: \(count) lines added, 0 taken out
        bots/pantry/SOUL.md: 1 lines added, 0 taken out
        bots/pantry/notes/menu.md: 1 lines added, 0 taken out

        The whole text is a file of \(whole.utf8.count) bytes with the digest \(sha256Hex(whole))

        """
    return (whole, summary)
  }

  @Test func aLargeRecipeShowsTheWholeFolderAndSignsTheSummary() async throws {
    let (demo, workspace) = try await open(.empty)
    let (whole, summary) = Self.largeImport()
    let recipe = ProposalRecord(
      id: "prp_recipe", kind: .recipe, target: "bots/pantry", diff: summary,
      diffBlob: sha256Hex(whole), origin: .imported, source: .object([:]), tainted: true,
      state: .open, createdAt: 0)
    await demo.daemon.turn {
      $0.keep(Data(whole.utf8))
      $0.signedProposals = [recipe.id]
      $0.suggest(recipe)
    }
    let model = SigningModel(
      SigningItem(request: .owner(recipe.yes), card: nil), workspace: workspace
    ) {}
    await model.load()
    guard case .owner(.proposal(let request), let shown?, _, _) = model.content else {
      Issue.record("The recipe could not be read")
      return
    }
    #expect(shown.utf8.elementsEqual(whole.utf8) && request.diffDigest == sha256Hex(summary))
    let bot = try #require(model.newBot)
    #expect(
      bot.picture == nil && bot.brings.first?.text == String(repeating: "Café menu. ", count: 3_000)
    )
    #expect(!model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    await model.sign()
    #expect(model.isDone && model.problem == nil)
    #expect(await demo.daemon.suggestions.first?.state == .accepted)
  }

  @Test func aLargeCardRequiresThePictureNamedInTheWholeChange() async throws {
    let (demo, workspace) = try await open(.empty)
    let jpeg = DemoPictures.photo(4, width: 64, height: 64)
    let picture = sha256Hex(jpeg)
    let (whole, summary) = Self.largeImport(picture: picture)
    await demo.daemon.keep(Data(whole.utf8))
    let missing = cardSheet(summary, blob: sha256Hex(whole), in: workspace)
    await missing.load()
    missing.end(of: missing.reading, isVisible: true)
    #expect(!missing.canSign && missing.botPicture == nil)
    await demo.daemon.keep(jpeg)
    let model = cardSheet(summary, blob: sha256Hex(whole), in: workspace)
    await model.load()
    model.end(of: model.reading, isVisible: true)
    #expect(model.newBot?.picture == picture && model.botPicture != nil && model.canSign)
  }

  @Test func aLargeChangeMustMatchTheSignedSummaryEvenFromCache() async throws {
    let (demo, workspace) = try await open(.empty)
    let (whole, summary) = Self.largeImport()
    let digest = sha256Hex(whole)
    let other = whole.replacing("Plan dinners.", with: "Plan lunches.")
    await demo.daemon.keep(Data(other.utf8))
    func refused(_ text: String, _ blob: Sha256?) async {
      let model = cardSheet(text, blob: blob, in: workspace)
      await model.load()
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign && model.newBot == nil && model.botPicture == nil)
      guard case .refused = model.content else {
        Issue.record("The sheet did not refuse the unverified change")
        return
      }
    }
    await refused(summary, nil)
    await refused(summary, sha256Hex(other))
    await refused(summary, digest)
    try workspace.store.keepOwnFile(Data(other.utf8), as: digest)
    await refused(summary, digest)
    try workspace.store.keepOwnFile(Data(whole.utf8), as: digest)
    await refused(summary.replacing("Its name: Pantry", with: "Its name: Other"), digest)
    await refused(summary.replacing("notes/menu.md", with: "notes/other.md"), digest)
    await refused(summary.replacing("\(whole.utf8.count) bytes", with: "1 bytes"), digest)
    await refused(summary + "More text\n", digest)
    await refused(whole, digest)
    var invalid = Data(whole.utf8)
    invalid[invalid.count - 2] = 0xff
    let invalidDigest = sha256Hex(invalid)
    try workspace.store.keepOwnFile(invalid, as: invalidDigest)
    await refused(summary.replacing(digest, with: invalidDigest), invalidDigest)
  }

  @Test func aRecipeWithAnUnreadableSummaryCannotBeSignedAsPlainText() async throws {
    let (demo, workspace) = try await open(.empty)
    let (whole, summary) = Self.largeImport()
    let recipe = ProposalRecord(
      id: "prp_recipe", kind: .recipe, target: "bots/pantry",
      diff: summary.replacing("A new bot: pantry\n", with: ""), diffBlob: sha256Hex(whole),
      origin: .imported, source: .object([:]), tainted: true, state: .open, createdAt: 0)
    await demo.daemon.keep(Data(whole.utf8))
    await demo.daemon.suggest(recipe)
    #expect(await sheet(recipe.yes, workspace).canSign == false)
  }

  @Test func alternateLookSpellingsStillRequireTheSignedPicture() async throws {
    let (demo, workspace) = try await open()
    let jpeg = DemoPictures.photo(4, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    let looks = [
      [
        "look:", "    shape: gem", "# Colour follows", "    colour: teal", "    picture: \(digest)",
      ],
      ["'look' :", "  \"picture\" : '\(digest)'"],
      ["look: {shape: gem, colour: teal, 'picture': \"\(digest)\"}"],
    ]
    for look in looks {
      let model = cardSheet(Self.text(look: look), in: workspace)
      await model.load()
      model.end(of: model.reading, isVisible: true)
      #expect(model.botPicture == nil && !model.canSign)
    }
    await demo.daemon.keep(jpeg)
    for look in looks {
      let text = Self.text(look: look)
      let model = cardSheet(text, in: workspace)
      await model.load()
      model.end(of: model.reading, isVisible: true)
      guard case .owner(.proposal(let request), let shown?, _, _) = model.content else {
        Issue.record("The signed change is missing")
        return
      }
      #expect(shown.utf8.elementsEqual(text.utf8) && request.diffDigest == sha256Hex(text))
      #expect(model.newBot?.picture == digest && model.botPicture != nil && model.canSign)
    }
  }

  @Test func anUncertainPictureCannotFallBackToSigningPlainText() async throws {
    let (_, workspace) = try await open()
    let digest = sha256Hex("photo")
    for text in [
      Self.text(look: ["look:", "  picture: \(digest)", "  'picture': \(digest)"]),
      Self.text(look: ["\"lo\\u006fk\":", "    picture: \(digest)"]),
      Self.text(look: ["look: {picture: wrong}"]),
      Self.text(look: ["look: {shape: gem,", "  picture: \(digest)}"]),
      Self.text(look: ["look:", "    picture: \(digest)"]).replacing("+1,3", with: "+1,2"),
      Self.text().replacing("+1,4", with: "+1,-1"),
    ] {
      let model = cardSheet(text, in: workspace)
      await model.load()
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign && model.botPicture == nil)
      guard case .refused = model.content else {
        Issue.record("An unreadable new bot was offered for signing")
        return
      }
    }
  }

  @Test func theOpenSheetWaitsForItsPictureAcrossReconnect() async throws {
    let (demo, workspace) = try await open(.empty)
    let jpeg = DemoPictures.photo(5, width: 64, height: 64)
    let digest = sha256Hex(jpeg)
    let text = Self.text(look: ["look:", "  picture: \(digest)"])
    let model = cardSheet(text, in: workspace)
    // The mirror can already have a new summary of the same signed change.
    let card = Samples().card(
      .proposal(ProposalCard(proposalId: "prp_1", diff: text, oneLine: "Pantry")))
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) == card }
    await demo.daemon.turn {
      $0.keep(jpeg)
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    let watching = Task { await model.run() }
    defer { watching.cancel() }
    try await eventually("the sheet has seen the mirror") { model.card == card }
    model.end(of: model.reading, isVisible: true)
    #expect(!model.canSign && model.botPicture == nil)
    guard case .loading = model.content else {
      Issue.record("The sheet stopped waiting for the picture")
      return
    }
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { workspace.link.isLive }
    #expect(!model.canSign)
    await model.linkChanged()
    #expect(model.newBot?.picture == digest && model.botPicture != nil && !model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  @Test func thePictureRowKeepsTheAvatarSizeAndSaysWhatWasVerified() async throws {
    let (demo, workspace) = try await open()
    let jpeg = DemoPictures.photo(6, width: 64, height: 64)
    await demo.daemon.keep(jpeg)
    let model = cardSheet(
      Self.text(look: ["look:", "  picture: \(sha256Hex(jpeg))"]), in: workspace)
    await model.load()
    let bot = try #require(model.newBot)
    let picture = try #require(model.botPicture)
    let verified = NewBotFacts(bot: bot, picture: picture)
    let ordinary = NewBotFacts(bot: bot)
    #if os(macOS)
      let heard = Heard(verified)
      #expect(heard.words.contains { $0.contains("Picture") && $0.contains("Verified") })
      let missing = Heard(ordinary)
      #expect(missing.words.contains { $0.contains("Picture") && $0.contains("Unavailable") })
    #else
      func height(_ view: some View) throws -> Int {
        let renderer = ImageRenderer(
          content: view.frame(width: 360).fixedSize(horizontal: false, vertical: true)
            .dynamicTypeSize(.accessibility5))
        return try #require(renderer.cgImage).height
      }
      // While the picture is still on its way nothing stands beside the avatar.
      let onItsWay = AvatarPictures(isLive: true) { _ in
        try? await Task.sleep(for: .seconds(3600))
        return nil
      }
      let expected = try height(ordinary.environment(\.avatarPictures, onItsWay))
      let shown = try height(verified)
      #expect(shown == expected)
    #endif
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

  #if os(macOS)
    @Test func onlyAnExistingStarterOffersAnotherCopy() throws {
      let travel = try starter("travel")
      let research = try starter("research")
      let rows = StarterRows(
        starters: [travel, research], bots: [BotFace(slug: travel.slug, name: travel.name)]
      ) { _ in }
      let words = Heard(rows).words
      #expect(words.contains { $0.contains(travel.name) && $0.contains("Make another") })
      #expect(words.contains { $0.contains(research.name) && !$0.contains("Make another") })
    }
  #endif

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
    let text = Self.text()
    let bot = try #require(NewBotText(text))
    check(NewBotToSign(bot: bot, change: text).padding(Space.l), "new-bot-sign", size)
  }

  @Test(arguments: Self.sizes) func whatItBringsLooksAsDrawn(size: DynamicTypeSize) throws {
    let text = Self.text(
      more: "--- /dev/null\n+++ bots/pantry/notes/menu.md\n@@ -0,0 +1,1 @@\n+Soup on Tuesdays.\n")
    let bot = try #require(NewBotText(text))
    check(NewBotToSign(bot: bot, change: text).padding(Space.l), "new-bot-sign-more", size)
  }
}
