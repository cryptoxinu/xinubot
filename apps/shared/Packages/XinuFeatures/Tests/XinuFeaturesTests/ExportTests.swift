import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuFeatures

/// The owner takes a space along: what is in it, the key, the signature, and the file (part 5 of L34).
@MainActor @Suite struct ExportTests {
  private struct Opened {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage
    let model: ExportModel
  }

  private func opened(
    _ change: @Sendable (inout FakeExports) -> Void = { _ in }, room: Int64? = nil
  ) async throws -> Opened {
    let (demo, workspace) = try await open(.scene("quiet"))
    await demo.daemon.turn { change(&$0.exports) }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = ExportModel(
      workspace: workspace, stage: stage, space: "personal", pause: .milliseconds(1),
      room: { room })
    await model.read()
    return Opened(demo: demo, workspace: workspace, stage: stage, model: model)
  }

  /// What the owner does on the sheet that the page opens.
  private func sign(_ it: Opened) async throws {
    let sheet = SigningModel(
      try #require(it.stage.signing), workspace: it.workspace, close: it.stage.endSigning)
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil)
  }

  /// As far as the file on the Mac.
  private func ready(_ it: Opened) async throws {
    await it.model.lookAt()
    it.model.makeKey()
    await it.model.sign()
    try await sign(it)
    await it.demo.daemon.finishExport()
    await it.model.read()
  }

  /// The system moves the file to where the owner wants it.
  private func put(_ file: FetchedExport?, _ change: (URL) throws -> Void = { _ in }) throws
    -> URL
  {
    let url = try #require(file).url
    let place = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.moveItem(at: url, to: place)
    try change(place)
    return place
  }

  // MARK: Words

  @Test func oneSentenceSaysWhatComesAlong() {
    var look = FakeExports().look
    #expect(
      ExportWords.inIt(look).hasPrefix(
        "312 messages in 14 chats, 25 files, 40 facts, and 12 notes, about "))
    (look.threads, look.messages, look.files, look.facts, look.notes) = (1, 1, 1, 0, 0)
    #expect(ExportWords.inIt(look).hasPrefix("1 message in 1 chat and 1 file, about "))
    (look.threads, look.messages, look.files) = (0, 0, 0)
    #expect(ExportWords.inIt(look) == "There is nothing in this space yet.")
  }

  @Test func oneSentenceSaysWhatStaysOut() throws {
    let words = try #require(ExportWords.notInIt(FakeExports().look.leftOut))
    #expect(
      words
        == "Not in it: what is in the vault, 3 things of other spaces, 1 chat that is private to another device, sign-ins, permissions, the log, and working copies of your bots."
    )
    #expect(ExportWords.notInIt([]) == nil)
    #expect(ExportWords.notInIt([LeftOut(what: .lostFiles, n: 0)]) == nil)
    // A newer Mac leaves something out that this app does not know. The owner hears that there is more.
    let more = [LeftOut(what: .unknown("dreams"), n: 2), LeftOut(what: .unknown("moods"))]
    #expect(ExportWords.notInIt(more)?.contains("no name for") == true)
    for what in LeftOut.What.known {
      let said = ExportWords.notInIt([LeftOut(what: what, n: 2)])
      #expect(said?.contains("_") == false, "\(what.rawValue)")
    }
  }

  @Test func theFileIsNamedByItsSpaceAndDay() throws {
    let zone = try #require(TimeZone(identifier: "UTC"))
    let at = Date(timeIntervalSince1970: 1_798_156_800)
    #expect(
      ExportWords.fileName("side-work", at: at, zone: zone) == "Xinu Side Work 2026-12-25.tar.age")
  }

  @Test func eachEndHasItsOwnSentence() {
    var state = ExportState(id: "exp_1", space: "work", at: 0, state: .failed, leftOut: [])
    var all: Set<String> = []
    for why in ExportState.Why.known {
      state.why = why
      all.insert(ExportWords.line(state))
    }
    #expect(all.count == ExportState.Why.known.count)
    (state.why, state.short) = (.diskFull, 3_000_000_000)
    #expect(ExportWords.line(state).contains("3"))
  }

  // MARK: The way

  @Test func theWholeWay() async throws {
    let it = try await opened()
    let model = it.model
    #expect(model.step == .choosing && model.look == nil)
    await model.lookAt()
    #expect(model.look?.messages == 312)

    model.makeKey()
    let key = try #require(model.key)
    #expect(model.step == .key)
    await model.sign()
    try await sign(it)
    await model.read()
    guard case .making = model.step else {
      Issue.record("\(model.step)")
      return
    }
    let signed = try #require(await it.demo.daemon.exports.signed.first)
    #expect(signed.space == "personal")
    #expect(try signed.recipients.key == key.recipient)
    #expect(signed.recipients.recovery == "age1recovery")
    #expect(model.key == key, "it stays to be copied")

    await it.demo.daemon.finishExport()
    try await eventually("the page hears of it") { it.workspace.news.exports > 0 }
    await model.read()
    await model.fetch()
    let file = try #require(model.file)
    #expect(file.url.lastPathComponent.hasPrefix("Xinu Personal "))
    let place = try put(file)
    defer { try? FileManager.default.removeItem(at: place) }
    await model.moved(to: place)
    #expect(model.problem == nil && model.file == nil)
    guard case .over(let over) = model.step else {
      Issue.record("\(model.step)")
      return
    }
    #expect(over.state == .saved)
    #expect(await it.demo.daemon.exports.all.first?.state == .saved)
    let bytes = await it.demo.daemon.exports.bytes
    #expect(try Data(contentsOf: place) == bytes)
    model.startAgain()
    #expect(model.step == .choosing && model.key == nil)
  }

  /// E13 and the plan of the key: it is in nothing that goes to the Mac.
  @Test func theKeyLeavesThisPageInNoRequest() async throws {
    let it = try await opened()
    await it.model.lookAt()
    it.model.makeKey()
    let key = try #require(it.model.key)
    await it.model.sign()
    try await sign(it)
    await it.model.read()
    let sent = await it.demo.daemon.seen.map { $0.path + String(decoding: $0.body, as: UTF8.self) }
    #expect(sent.contains { $0.hasPrefix("/exports") })
    let plain = PaperForm.plain(key.text)
    for one in sent {
      #expect(!one.contains(key.text) && !one.contains(plain) && !one.contains(key.groups[0]))
    }
    #expect(!"\(it.model.key as Any)".contains(key.groups[0]))
  }

  @Test func withoutASignatureNothingIsMade() async throws {
    let it = try await opened()
    await it.model.lookAt()
    it.model.makeKey()
    await it.model.sign()
    it.stage.endSigning()
    await it.model.read()
    #expect(it.model.step == .key)
    #expect(await it.demo.daemon.exports.all.isEmpty)
    it.model.forgetKey()
    #expect(it.model.step == .choosing && it.model.key == nil)
  }

  /// A large space takes the Mac longer than one request may.
  @Test func aLongLookIsAskedForAgain() async throws {
    let it = try await opened()
    await it.demo.daemon.turn { $0.lostRoutes["/exports/preview?space=personal"] = 2 }
    await it.model.lookAt()
    #expect(it.model.look != nil && it.model.problem == nil)
  }

  @Test func anotherSpaceIsLookedAtAnew() async throws {
    let it = try await opened()
    await it.model.lookAt()
    it.model.space = "work"
    #expect(it.model.look == nil, "nothing of the one space stands under the name of the other")
  }

  // MARK: What goes wrong

  @Test func aFileThatIsNotWholeIsNotCountedAsSaved() async throws {
    let it = try await opened()
    try await ready(it)
    await it.model.fetch()
    let place = try put(it.model.file) { try Data("half".utf8).write(to: $0) }
    defer { try? FileManager.default.removeItem(at: place) }
    await it.model.moved(to: place)
    #expect(it.model.problem == Words.export(.otherFile))
    #expect(await it.demo.daemon.exports.all.first?.state == .ready, "the Mac keeps its own")
    await it.model.fetch()
    #expect(it.model.file != nil, "it can be saved once more")
  }

  /// E7: something was purged between the file and the word that it is saved.
  @Test func aFileThatIsMadeAgainWithoutSomethingIsToBeDeleted() async throws {
    let it = try await opened()
    try await ready(it)
    await it.model.fetch()
    let place = try put(it.model.file)
    defer { try? FileManager.default.removeItem(at: place) }
    await it.demo.daemon.turnExport { ($0.state, $0.sha256, $0.size) = (.making, nil, nil) }
    await it.model.moved(to: place)
    #expect(it.model.problem == Words.export(.notReady))
    guard case .making = it.model.step else {
      Issue.record("\(it.model.step)")
      return
    }
    #expect(it.model.key != nil, "the new file has the same lock")
  }

  @Test func theOneThatWasFetchedGoesWhenItIsMadeAgain() async throws {
    let it = try await opened()
    try await ready(it)
    await it.model.fetch()
    let url = try #require(it.model.file).url
    #expect(FileManager.default.fileExists(atPath: url.path(percentEncoded: false)))
    await it.demo.daemon.turn { $0.exports.bytes = Data("without it".utf8) }
    await it.demo.daemon.finishExport()
    await it.model.read()
    #expect(it.model.file == nil)
    #expect(!FileManager.default.fileExists(atPath: url.path(percentEncoded: false)))
  }

  @Test func theMacHearsLaterThatItIsSaved() async throws {
    let it = try await opened()
    try await ready(it)
    await it.model.fetch()
    let place = try put(it.model.file)
    defer { try? FileManager.default.removeItem(at: place) }
    await it.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !it.workspace.link.isLive }
    await it.model.moved(to: place)
    #expect(it.model.problem?.hasPrefix("The file is saved.") == true)
    await it.demo.daemon.turn { $0.unreachable = nil }
    await it.workspace.retry()
    try await eventually("the link is back") { it.workspace.link.isLive }
    await it.model.read()
    #expect(it.model.problem == nil)
    #expect(await it.demo.daemon.exports.all.first?.state == .saved)
  }

  @Test func aFullDeviceFetchesNothing() async throws {
    let it = try await opened(room: 1_000)
    try await ready(it)
    await it.model.fetch()
    #expect(it.model.file == nil && it.model.problem?.contains("more room") == true)
    #expect(await !it.demo.daemon.seen.contains { $0.path.hasSuffix("/file") })
  }

  #if os(macOS)
    /// Asked what it could clear, macOS says too much of the first volume, and 0 of the second.
    @Test func onlyWhatIsFreeNowCountsOnAMac() throws {
      for path in ["/System/Volumes/Data", "/System/Volumes/Preboot"] {
        let size = try FileManager.default.attributesOfFileSystem(forPath: path)[.systemFreeSize]
        let free = try #require(size as? NSNumber).int64Value
        let said = try #require(ExportModel.free(at: URL(filePath: path)))
        #expect(said > 0 && abs(said - free) < 1 << 30, "\(path)")
      }
    }
  #endif

  @Test func theOwnerEndsIt() async throws {
    let it = try await opened()
    try await ready(it)
    await it.model.end()
    #expect(it.model.step == .choosing && it.model.key == nil)
    #expect(await it.demo.daemon.exports.all.first?.why == .owner)
  }

  /// The app was closed while the Mac was at it.
  @Test func anExportIsFoundAgainAndSoIsItsEnd() async throws {
    let it = try await opened()
    try await ready(it)
    let later = ExportModel(workspace: it.workspace, stage: it.stage, space: "personal")
    await later.read()
    guard case .ready = later.step else {
      Issue.record("\(later.step)")
      return
    }
    #expect(later.key == nil, "the key was shown once")
    await it.demo.daemon.turnExport { ($0.state, $0.why) = (.failed, .diskFull) }
    let last = ExportModel(workspace: it.workspace, stage: it.stage, space: "personal")
    await last.read()
    guard case .over(let over) = last.step else {
      Issue.record("\(last.step)")
      return
    }
    #expect(over.why == .diskFull)
    // One of long ago is no news.
    await it.demo.daemon.turnExport { $0.at -= 3 * 24 * 60 * 60 * 1000 }
    let old = ExportModel(workspace: it.workspace, stage: it.stage, space: "personal")
    await old.read()
    #expect(old.step == .choosing)
  }

  @Test func theCardOnYouSaysHowFarItIs() {
    var state = ExportState(id: "exp_1", space: "work", at: 0, state: .making, leftOut: [])
    #expect(ExportWords.card(state) == "Work is being packed")
    state.state = .ready
    #expect(ExportWords.card(state) == "Work is ready to save")
    #expect(ExportWords.card(nil) == "Take a space along")
  }
}
