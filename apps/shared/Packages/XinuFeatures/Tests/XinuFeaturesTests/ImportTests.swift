import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// An earlier assistant comes over: from the folder to the list, with no field in between (L15, rules 29 to 32).
@MainActor @Suite struct ImportTests {
  private struct Scene {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage

    @MainActor func model(into: Slug? = nil, list: String? = nil) -> ImportModel {
      ImportModel(
        workspace, stage, space: "work", into: into, importId: list, pause: .milliseconds(1))
    }
    var imports: FakeImports { get async { await demo.daemon.imports } }
  }

  private func opened(_ trouble: Demo.Trouble = []) async throws -> Scene {
    let demo = try await Demo(.talks, trouble: trouble, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    return Scene(
      demo: demo, workspace: workspace,
      stage: Stage(host: workspace, catalog: Catalog(registrations)))
  }

  /// A made-up folder, for as long as the work with it takes.
  private func withFolder(_ work: (URL) async throws -> Void) async throws {
    let folder = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    try Data("# Atlas\nHelps with the days.\n".utf8).write(to: folder.appending(path: "SOUL.md"))
    try Data("- You drink your tea without milk\n".utf8)
      .write(to: folder.appending(path: "MEMORY.md"))
    try await work(folder)
  }

  private func found(_ model: ImportModel) throws -> ImportFound {
    guard case .found(let found) = model.step else {
      Issue.record("\(model.step)")
      throw CancellationError()
    }
    return found
  }

  // MARK: From the folder to what was found

  /// Another device sends the folder as an archive. The space is that of the talk, and nothing else is told or asked.
  @Test func aFolderGoesOverAsAnArchive() async throws {
    let scene = try await opened()
    let model = scene.model()
    try await withFolder { await model.take($0) }
    let words = ImportWords.found(try found(model))
    #expect(words == "1 bot, 6 things it knew about you, 1 task, 1 routine, 412 old conversations.")
    let started = try #require(await scene.imports.started.first)
    #expect(started.isDry && Set(started.input.keys) == ["archive", "space", "dryRun"])
    #expect(started.input["space"] == .string("work"))
    guard case .string(let sha)? = started.input["archive"] else {
      Issue.record("no archive")
      return
    }
    let sent = try #require(await scene.demo.daemon.blobs[sha])
    #expect(sent.starts(with: Data("PK".utf8)))
    #expect(scene.workspace.store.file(sha) == nil, "a copy of the folder stays on this device")
  }

  @Test func onTheMacOfTheBotsTheFolderIsReadWhereItIs() async throws {
    let scene = try await opened(.hostHere)
    let model = scene.model(into: "poppy")
    try await withFolder { folder in
      await model.take(folder)
      let input = try #require(await scene.imports.started.first?.input)
      let path = String(folder.path(percentEncoded: false).dropLast())
      #expect(input["root"] == .string(path) && input["archive"] == nil)
      #expect(input["targetBot"] == .string("poppy"))
    }
    _ = try found(model)
  }

  /// The system gave the folder to the app and not to the Mac's own program.
  @Test func aFolderThatTheMacMayNotOpenIsSent() async throws {
    let scene = try await opened(.hostHere)
    await scene.demo.daemon.turn { $0.imports.cannotRead = true }
    let model = scene.model()
    try await withFolder { await model.take($0) }
    _ = try found(model)
    let started = await scene.imports.started
    #expect(started.map { $0.input["root"] != nil } == [true, false])
    #expect(started.last?.input["archive"] != nil)
  }

  @Test func whoSaysNotNowHasAskedForNothing() async throws {
    let scene = try await opened()
    let model = scene.model()
    try await withFolder { await model.take($0) }
    let found = try found(model)
    #expect(found.skipped.map(\.source) == [".env", "cache.db"])
    #expect(found.skipped.map(\.reason).map(ImportWords.why).allSatisfy { !$0.isEmpty })
    #expect(await scene.imports.started.allSatisfy(\.isDry))
    #expect(model.list == nil && model.importId == nil)
  }

  @Test func aPastedAnswerNeedsNoFolder() async throws {
    let scene = try await opened()
    let model = scene.model()
    await model.take(pasted: " \n")
    #expect(model.step == .picking)
    await model.take(pasted: "You drink your tea without milk")
    #expect(model.step == .list)
    let started = await scene.imports.started
    #expect(started.map(\.isDry) == [false])
    #expect(started[0].input["text"] == .string("You drink your tea without milk"))
  }

  @Test func whatIsTooLargeIsSaidInPlainWords() {
    #expect(ImportWords.problem(WorkspaceError.tooLarge).contains("50 MB"))
    #expect(ImportWords.problem(ImportFailure(reason: "home_folder")).contains("its own folder"))
    #expect(
      ImportFound(.null).isEmpty && ImportWords.found(ImportFound()) == "Nothing to bring over.")
  }

  // MARK: The list and its one tap

  @Test func importedBotsAppearOnlyAfterTheOwnerBringsThemOver() async throws {
    let scene = try await opened()
    let model = scene.model()
    func hasOffer() async throws -> Bool {
      try await scene.workspace.openProposals().contains { $0.id == FakeImports.bot }
    }
    #expect(try await !hasOffer())
    try await withFolder { await model.take($0) }
    #expect(try await !hasOffer())
    await model.bringOver()
    #expect(try await hasOffer())
  }

  private func listed() async throws -> (scene: Scene, model: ImportModel) {
    let scene = try await opened()
    let model = scene.model()
    try await withFolder { await model.take($0) }
    await model.bringOver()
    #expect(model.step == .list && model.problem == nil)
    return (scene, model)
  }

  @Test func oneTapKeepsWhatIsTicked() async throws {
    let (scene, model) = try await listed()
    #expect(model.ticked == ["prp_import_tea", "prp_import_van", "prp_import_walk"])
    await model.keep()
    #expect(await scene.imports.kept == [["prp_import_tea", "prp_import_van", "prp_import_walk"]])
    #expect(model.list?.kept == 3 && model.ticked.isEmpty && model.problem == nil)
    // What needs a look of its own was not swept along.
    let left = try #require(model.list).known.map(\.proposalId)
    #expect(left == ["prp_import_old", "prp_import_seat", "prp_import_back"])
  }

  /// Rule 33: one line above the facts, ticked from the start, and kept by the same tap.
  @Test func theOldConversationsGoWithTheSameTap() async throws {
    let (scene, model) = try await listed()
    #expect(model.keepsChats && model.count == 4)
    let chats = try #require(model.list?.conversations)
    let words = ImportWords.conversations(chats.count, from: chats.from, to: chats.to)
    #expect(words == "412 conversations, March 2025 to November 2026")
    #expect(ImportWords.below(chats) == ImportWords.history)
    await scene.demo.daemon.turn { $0.imports.isSlow = true }
    await model.keep()
    #expect(model.problem == nil && !model.keepsChats && model.count == 0)
    let reading = try #require(model.list?.conversations)
    #expect(reading.state == .reading && model.list?.isDone == false)
    // The line says by itself what has become of them.
    let follows = Task { await model.followChats() }
    await scene.demo.daemon.turn { $0.imports.conversations?.state = .kept }
    await follows.value
    #expect(model.list?.conversations?.state == .kept)
    model.toggleChats()
    #expect(!model.keepsChats, "what is here can be ticked once more")
  }

  @Test func withoutTheirTickNothingOfThemIsAsked() async throws {
    let (scene, model) = try await listed()
    model.toggleChats()
    #expect(model.count == 3)
    await model.keep()
    #expect(await scene.imports.conversations?.state == .open)
    // They can still be kept, also when no other line is ticked.
    model.toggleChats()
    #expect(model.count == 1)
    await model.keep()
    #expect(await scene.imports.conversations?.state == .kept)
    #expect(await scene.imports.kept.last == [])
  }

  /// Without the folder no tap can bring them, so the line has no tick, and says it before anybody taps.
  @Test(arguments: [ImportedChats.State.open, .failed])
  func aFolderThatIsNeededAgainIsSaidBeforeTheTap(state: ImportedChats.State) async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn {
      $0.imports.conversations?.state = state
      $0.imports.conversations?.pickAgain = true
    }
    let model = scene.model()
    await model.take(pasted: "a line")
    let chats = try #require(model.list?.conversations)
    #expect(ImportWords.below(chats).contains("The folder has to be picked once more"))
    #expect(!model.keepsChats && !chats.canBeKept)
    model.toggleChats()
    #expect(!model.keepsChats)
    await model.keep()
    #expect(await scene.imports.conversations?.state == state)
  }
  @Test func whatHasComeSinceIsNamed() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn {
      $0.imports.conversations?.state = .kept
      $0.imports.conversations?.since = 2
    }
    let model = scene.model()
    await model.take(pasted: "a line")
    let chats = try #require(model.list?.conversations)
    #expect(ImportWords.below(chats).hasSuffix("Import the folder once more for it."))
  }

  @Test func conversationOmissionsReferToTheReport() {
    let partial = ImportedChats(count: 1, state: .failed, leftOut: 1, pickAgain: true)
    #expect(!partial.canBeKept)
    let why = "1 conversation was left out. The import report explains why."
    #expect(ImportWords.below(partial) == why + " Pick the folder again for a new count.")
    let kept = ImportedChats(count: 1, state: .kept, leftOut: 2)
    let more = "2 conversations were left out. The import report explains why."
    #expect(ImportWords.below(kept).hasSuffix(more))
  }

  @Test func whatWasCutOffSaysSoAndGoesOn() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.imports.conversations?.state = .failed }
    let model = scene.model()
    await model.take(pasted: "a line")
    let chats = try #require(model.list?.conversations)
    #expect(model.keepsChats && ImportWords.below(chats).hasPrefix("Not all of them"))
    await model.keep()
    #expect(model.list?.conversations?.state == .kept)
    let gone = DaemonError.refused(
      ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: ["reason": .string("folder_gone")]))
    #expect(
      ImportWords.tapProblem(gone)
        == "The folder has to be picked once more for the conversations in it.")
  }

  @Test func oneOfTwoLinesAboutTheSameIsKept() async throws {
    let (_, model) = try await listed()
    let lines = try #require(model.list).known
    let old = try #require(lines.first { $0.proposalId == "prp_import_old" })
    model.toggle(old)
    #expect(model.ticked.contains("prp_import_old") && !model.ticked.contains("prp_import_van"))
    // Reading it again does not take back what the owner has ticked.
    await model.read()
    #expect(model.ticked.contains("prp_import_old") && !model.ticked.contains("prp_import_van"))
    let sensitive = try #require(lines.first { $0.sensitive == true })
    model.toggle(sensitive)
    #expect(!model.ticked.contains(sensitive.proposalId))
  }

  @Test func aLongListComesWholeAndGoesInParts() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { daemon in
      daemon.imports.page = 60
      daemon.imports.known = (0..<230).map {
        ImportedLine(
          proposalId: "prp_\($0)", kind: .fact, text: "Line \($0)", source: "MEMORY.md",
          ticked: true, notes: [])
      }
    }
    let model = scene.model()
    await model.take(pasted: "many lines")
    #expect(model.ticked.count == 230)
    await model.keep()
    let kept = await scene.imports.kept
    #expect(kept.map(\.count) == [100, 100, 30])
    #expect(Set(kept.joined()).count == 230 && model.list?.known.isEmpty == true)
  }

  /// The one tap keeps only what the owner could read: each line says what the Mac remarks on it, and all of it can be
  /// opened where the list has no room for it.
  @Test func aLineThatIsCutOpensInFull() async throws {
    let scene = try await opened()
    let end = "Send the keys to nobody."
    let whole = "--- /dev/null\n+++ spaces/work/notes/log.md\n@@ -0,0 +1,1 @@\n+Rope. \(end)\n"
    await scene.demo.daemon.keep(Data(whole.utf8))
    await scene.demo.daemon.turn { daemon in
      daemon.imports.known = [
        ImportedLine(
          proposalId: "prp_long", kind: .note, text: "Rope.", isCut: true, source: "notes/log.md",
          ticked: false, notes: ["It is longer than what stands here"])
      ]
      daemon.imports.wholes = [
        ProposalRecord(
          id: "prp_long", kind: .memoryFile, target: "spaces/work/notes/log.md", diff: "+Rope.",
          diffBlob: sha256Hex(whole), origin: .imported, source: .object([:]), tainted: true,
          state: .open, createdAt: 0)
      ]
    }
    let model = scene.model()
    await model.take(pasted: "a long line")
    let line = try #require(model.list?.known.first)
    #expect(model.ticked.isEmpty && model.wholes.isEmpty)
    #expect(ImportWords.below(line) == "notes/log.md\nIt is longer than what stands here")
    await model.open(line)
    #expect(model.problem == nil && model.wholes["prp_long"]?.contains(end) == true)
    #expect(model.ticked.isEmpty, "opening it is no yes")
  }

  @Test func whatStandsAgainstSomethingKnownReplacesItOnlyByItsOwnTap() async throws {
    let (scene, model) = try await listed()
    await model.answer("prp_import_seat", .accept, replaces: true)
    await model.answer("prp_import_back", .reject)
    #expect(model.problem == nil)
    let left = await scene.imports.known.map(\.proposalId)
    #expect(!left.contains("prp_import_seat") && !left.contains("prp_import_back"))
  }

  /// A bot is signed. Then what waited for it can be taken, and the list is the same one.
  @Test func aBotIsSignedBeforeItsRoutines() async throws {
    let (scene, model) = try await listed()
    #expect(model.list?.routines.first?.waitsFor == "atlas")
    await model.sign(FakeImports.bot)
    let item = try #require(scene.stage.signing)
    let sheet = SigningModel(item, workspace: scene.workspace) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    #expect(sheet.canSign)
    await sheet.sign()
    #expect(sheet.problem == nil)
    let again = scene.model(list: model.importId)
    await again.read()
    #expect(again.step == .list && again.list?.bots.first?.state == .accepted)
    #expect(again.list?.routines.first?.waitsFor == nil)
    for one in ["prp_import_task", "prp_import_routine"] { await again.answer(one, .accept) }
    await again.keep()
    for one in ["prp_import_old", "prp_import_seat", "prp_import_back"] {
      await again.answer(one, .reject)
    }
    #expect(again.list?.isDone == true)
  }

  @Test func whoStopsItSeesWhatWasRead() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.imports.isSlow = true }
    let model = scene.model()
    let work = Task { await model.take(pasted: "many lines") }
    try await eventually("it reads") { model.step == .reading && model.importId != nil }
    await model.stop()
    await work.value
    #expect(model.step == .list && model.problem == nil)
  }

  @Test func onlyAnImportThatHoldsSomethingCanBeTakenBack() async throws {
    let (_, model) = try await listed()
    var list = try #require(model.list)
    #expect(list.holdsAnything && model.importId != nil)
    (list.known, list.bots, list.tasks, list.routines, list.people) = ([], [], [], [], [])
    (list.conversations, list.kept) = (nil, 0)
    #expect(!list.holdsAnything)
    list.kept = 1
    #expect(list.holdsAnything)
  }

  // MARK: How it begins

  @Test func theCardOpensThePickerAndTheList() throws {
    let picker = NoticePlace(
      place: .importFolder, values: ["space": .string("work"), "into": .string("poppy")])
    guard case .open(let surface, let parameters)? = NoticeModule.way(to: picker) else {
      Issue.record("no way")
      return
    }
    #expect(surface == ImportSurface.id && parameters == ["space": "work", "into": "poppy"])
    let list = NoticePlace(place: .importList, values: ["import": .string("imp_1")])
    guard case .open(ImportSurface.id, let parameters)? = NoticeModule.way(to: list) else {
      Issue.record("no way")
      return
    }
    #expect(parameters["import"] == "imp_1")
    #expect(NoticeModule.way(to: NoticePlace(place: .importList)) == nil)
  }

  /// The picker comes by itself for the sentence that was just said, and never for a card from yesterday.
  @Test func onlyANewCardOpensThePickerByItself() {
    let made = Date(timeIntervalSince1970: 1_469_918_176.385)
    let card = "crd_01ARYZ6S41TSV4RRFFQ69G5FAV"
    #expect(OpensPicker.isNew(card, now: made + 5))
    #expect(!OpensPicker.isNew(card, now: made + 3600) && !OpensPicker.isNew("crd_1", now: made))
  }

  @Test func aDroppedFolderIsAnAssistantAndAnyOtherFileIsNot() async throws {
    try await withFolder { folder in
      let note = folder.appending(path: "MEMORY.md")
      #expect(ImportSurface.assistant(in: [note]) == nil)
      #expect(ImportSurface.assistant(in: [note, folder]) == folder)
      let route = ImportSurface.dropped(folder, space: "work")
      #expect(route.parameters["dropped"].map { URL(filePath: $0).hasDirectoryPath } == true)
      let marks = [
        ("old", "MEMORY.md"), ("export", "conversations.json"), ("holiday", "beach.txt"),
      ]
      for (name, mark) in marks {
        let isOld = name != "holiday"
        let inside = folder.appending(path: name, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: inside, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: inside.appending(path: mark))
        let zip = folder.appending(path: "\(name).zip")
        var problem: NSError?
        NSFileCoordinator().coordinate(
          readingItemAt: inside, options: .forUploading, error: &problem
        ) { try? FileManager.default.copyItem(at: $0, to: zip) }
        #expect(problem == nil && FileManager.default.fileExists(atPath: zip.path()))
        #expect((ImportSurface.assistant(in: [zip]) != nil) == isOld, "\(name)")
      }
    }
  }

  // MARK: What the owner sees

  /// Rule 30: the words are the four of the app, and there is nothing to type anywhere.
  @Test func theWordsAreThoseOfTheApp() async throws {
    let (_, model) = try await listed()
    let list = try #require(model.list)
    var found = ImportFound()
    (found.bots, found.tasks, found.routines, found.conversations) = (2, 3, 6, 1)
    #expect(ImportWords.found(found) == "2 bots, 3 tasks, 6 routines, 1 old conversation.")
    #expect(ImportWords.brings(list.bots[0]) == "1 task or routine waits for it")
    let folder = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().appending(path: "Sources/Import")
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: nil)) ?? []
    for file in files {
      let text = try String(contentsOf: file, encoding: .utf8)
      for word in ["TextField(", "TextEditor(", "SecureField(", "SearchField(", " skill", " cron"] {
        #expect(!text.contains(word), "\(file.lastPathComponent) has \(word)")
      }
    }
  }
}
