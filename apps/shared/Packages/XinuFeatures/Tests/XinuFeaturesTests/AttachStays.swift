import Foundation
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// Holds back what is read until a test lets it go.
@MainActor private final class Gate {
  private var waiting: [CheckedContinuation<Void, Never>] = []
  private var isOpen = false
  private(set) var asked = 0

  func pass() async {
    asked += 1
    if !isOpen { await withCheckedContinuation { waiting.append($0) } }
  }

  func open() {
    isOpen = true
    for one in waiting { one.resume() }
    waiting = []
  }
}

/// What is read for a message belongs to its talk. No screen has to be there, nothing that was typed goes, and nothing
/// that was sent comes back.
@MainActor @Suite struct AttachStays {
  private let gate = Gate()

  private func photo(_ number: Int, held: Bool = false) -> PickedItem {
    PickedItem(isPhoto: true) { [gate] in
      if held { await gate.pass() }
      return PickedFile(
        data: DemoPictures.photo(number, width: 300, height: 200), name: "IMG_\(number).jpg",
        type: .jpeg, isPhoto: true)
    }
  }

  private func talk(_ workspace: Workspace) async throws -> ThreadId {
    for await content in workspace.store.observeRoster() {
      if let talk = content.threads.first(where: { $0.thread.bot == "poppy" }) {
        return talk.id
      }
    }
    throw CancellationError()
  }

  /// A screen of the talk, as each opening makes a new one.
  private func screen(
    _ talk: ThreadId, _ workspace: Workspace
  ) async throws -> (model: ThreadModel, close: () -> Void) {
    let model = ThreadModel(talk, workspace: workspace)
    let follow = Task { await model.follow() }
    try await eventually("loaded") { model.isLoaded }
    return (model, { follow.cancel() })
  }

  private func sent(_ demo: Demo, with words: String) async -> [MessageRecord] {
    await demo.daemon.messages.filter { message in
      message.role == .owner
        && message.blocks.contains {
          if case .text(let text) = $0 { text.text == words } else { false }
        }
    }
  }

  @Test func newerWordsStayWhilePhotosAreRead() async throws {
    let (_, workspace) = try await open()
    let talk = try await talk(workspace)
    let first = try await screen(talk, workspace)
    first.model.text = "old words"
    Task { await first.model.take([photo(1), photo(2, held: true)]) }
    try await eventually("one is there") { first.model.attachments.count == 1 }
    first.close()
    let second = try await screen(talk, workspace)
    defer { second.close() }
    #expect(second.model.text == "old words" && second.model.attaching == 1)
    #expect(!second.model.canSend)
    second.model.text = "the new words"
    gate.open()
    try await eventually("both are there") { second.model.attachments.count == 2 }
    #expect(second.model.text == "the new words" && second.model.canSend)
    try await eventually("and in the store") {
      let kept = try await workspace.store.composer(talk).text
      return kept.text == "the new words" && kept.attachments.count == 2
    }
  }

  /// The owner leaves while five photos are read, types, sends and comes back.
  @Test func itIsExactlyOneMessage() async throws {
    let (demo, workspace) = try await open()
    let talk = try await talk(workspace)
    let first = try await screen(talk, workspace)
    let reading = Task { await first.model.take((0..<5).map { photo($0, held: true) }) }
    try await eventually("they are read") { gate.asked == 1 }
    first.close()
    let second = try await screen(talk, workspace)
    second.model.text = "what are these?"
    #expect(!second.model.canSend)
    gate.open()
    await reading.value
    #expect(second.model.canSend)
    await second.model.send()
    second.close()
    try await eventually("it arrives") { await !sent(demo, with: "what are these?").isEmpty }
    let third = try await screen(talk, workspace)
    defer { third.close() }
    try await eventually("nothing waits") { third.model.content.outbox.isEmpty }
    #expect(third.model.text.isEmpty && third.model.attachments.isEmpty)
    #expect(try await workspace.store.composer(talk).text.isEmpty)
    let all = await sent(demo, with: "what are these?")
    #expect(all.count == 1 && all.first?.blocks.count == 6)
  }

  /// Nobody looks at the talk while they are read. They are there when somebody does.
  @Test func theyAreReadWithoutAScreen() async throws {
    let (_, workspace) = try await open()
    let talk = try await talk(workspace)
    let first = try await screen(talk, workspace)
    let reading = Task { await first.model.take([photo(1, held: true), photo(2)]) }
    try await eventually("they are read") { gate.asked == 1 }
    first.close()
    gate.open()
    await reading.value
    #expect(try await workspace.store.composer(talk).text.attachments.count == 2)
    let second = try await screen(talk, workspace)
    defer { second.close() }
    #expect(second.model.attachments.map(\.name) == ["IMG_1.jpg", "IMG_2.jpg"])
  }

  /// One that hangs in iCloud holds up neither the others nor the message. When it comes after that, it stands alone, and
  /// what was sent does not come back with it.
  @Test func aLatePhotoHoldsUpNothing() async throws {
    let (demo, workspace) = try await open()
    let talk = try await talk(workspace)
    let (model, close) = try await screen(talk, workspace)
    defer { close() }
    let patience = Gate()
    model.composer.patience = {
      // The other one is waited for as long as it takes.
      if patience.asked == 0 {
        await patience.pass()
      } else {
        try await Task.sleep(for: .seconds(60))
      }
    }
    let reading = Task { await model.take([photo(1, held: true), photo(2)]) }
    try await eventually("it is waited for") { patience.asked == 1 }
    #expect(model.attaching == 2 && !model.canSend)
    patience.open()
    await reading.value
    #expect(model.composer.readings.map(\.state) == [.late] && model.composer.readings[0].isPhoto)
    #expect(model.attachments.map(\.name) == ["IMG_2.jpg"] && model.canSend)
    model.text = "only this one"
    await model.send()
    try await eventually("it arrives") { await sent(demo, with: "only this one").count == 1 }
    gate.open()
    try await eventually("the late one is here") { model.attachments.map(\.name) == ["IMG_1.jpg"] }
    #expect(model.text.isEmpty && model.composer.readings.isEmpty)
    #expect(await sent(demo, with: "only this one").first?.blocks.count == 2)
  }

  @Test func aLatePhotoCanBeAskedForAgainOrLetGo() async throws {
    let (_, workspace) = try await open()
    let model = try await ThreadModel(talk(workspace), workspace: workspace)
    let patience = Gate()
    patience.open()
    model.composer.patience = { await patience.pass() }
    var tries = 0
    let stuck = PickedItem(isPhoto: true) { [gate] in
      tries += 1
      if tries == 1 { await gate.pass() }
      if tries == 2 { throw PickedItem.Unreadable() }
      return PickedFile(
        data: DemoPictures.photo(7, width: 300, height: 200), name: "IMG_7.jpg", type: .jpeg,
        isPhoto: true)
    }
    await model.take([stuck])
    let id = try #require(model.composer.readings.first?.id)
    // A try that fails leaves it where it is.
    model.composer.readAgain(id)
    try await eventually("the second try fails") {
      tries == 2 && model.composer.readings.first?.state == .late
    }
    #expect(model.attachments.isEmpty)
    model.composer.readAgain(id)
    try await eventually("the third brings it") { model.attachments.count == 1 }
    #expect(model.composer.readings.isEmpty)
    // What the first try brings after all is not taken twice.
    gate.open()
    try await Task.sleep(for: .milliseconds(50))
    #expect(model.attachments.count == 1)
  }

  @Test func whatIsReadCanBeLetGo() async throws {
    let (_, workspace) = try await open()
    let model = try await ThreadModel(talk(workspace), workspace: workspace)
    model.text = "without it"
    let reading = Task { await model.take([photo(1, held: true), photo(2, held: true)]) }
    try await eventually("it is read") { gate.asked == 1 }
    let both = model.composer.readings.map(\.id)
    both.reversed().forEach(model.composer.stopReading)
    #expect(model.attaching == 0 && model.canSend)
    gate.open()
    await reading.value
    #expect(model.attachments.isEmpty && model.problem == nil && gate.asked == 1)
  }

  /// The phone locks itself while the third of five photos still comes from iCloud (FP-15).
  @Test(arguments: [false, true])
  func whatTheLockCutOffIsSaid(isHeld: Bool) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let session = TestSession()
    let demo = try await Demo(
      session: session, mirror: FolderVault(folder: folder), pace: .milliseconds(1))
    /// Locks the phone when it is open, and opens it.
    func opened() async throws -> Workspace {
      if case .open = demo.client.phase {
        session.send(.locked)
        try await eventually("locked") {
          if case .locked = demo.client.phase { true } else { false }
        }
        await demo.client.unlock()
      } else {
        await demo.client.start()
      }
      guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
      return workspace
    }
    var workspace = try await opened()
    let talk = try await talk(workspace)
    var (model, close) = try await screen(talk, workspace)
    model.text = "all five"
    let first = model
    let reading = Task { await first.take((0..<5).map { photo($0, held: isHeld && $0 == 2) }) }
    if isHeld {
      try await eventually("the third is read") { gate.asked == 1 }
    } else {
      await reading.value
    }
    #expect(model.composer.lost == 0)
    let here = isHeld ? 2 : 5
    try await eventually("the others are kept") {
      try await workspace.store.composer(talk).text.attachments.count == here
    }
    close()

    // It is still said after a second lock.
    for _ in 0..<2 {
      workspace = try await opened()
      (model, close) = try await screen(talk, workspace)
      try await eventually("the words are there") { model.text == "all five" }
      #expect(model.attachments.count == here && model.composer.readings.isEmpty)
      #expect(model.composer.lost == 5 - here)
      close()
    }
    gate.open()
    // The store closes before its folder goes.
    guard isHeld else { return await demo.client.quit() }

    // Picking them again answers it, and so does sending without them.
    await model.take([photo(2)])
    #expect(model.composer.lost == 0 && model.attachments.count == 3)
    try await eventually("nothing is awaited") {
      try await workspace.store.composer(talk).awaited == 0
    }
    workspace = try await opened()
    (model, close) = try await screen(talk, workspace)
    defer { close() }
    try await eventually("three are there") { model.attachments.count == 3 }
    #expect(model.composer.lost == 0)
    await demo.client.quit()
  }

  /// One that was late when the message went is still missing. With nothing else unsent it is said once.
  @Test func aLatePhotoThatNeverCameIsSaidOnce() async throws {
    let (_, workspace) = try await open()
    let talk = try await talk(workspace)
    try await workspace.store.expect(1, in: talk)
    let (model, close) = try await screen(talk, workspace)
    defer { close() }
    try await eventually("it is said") { model.composer.lost == 1 }
    try await eventually("and not again") {
      try await workspace.store.composer(talk).awaited == 0
    }
    model.text = "without it"
    #expect(model.composer.lost == 1)
    await model.send()
    #expect(model.composer.lost == 0)
  }

  /// What goes with its place says so, also on a screen that was opened later.
  @Test func theOriginalIsKnownOnEveryScreen() async throws {
    let (_, workspace) = try await open()
    let talk = try await talk(workspace)
    let first = try await screen(talk, workspace)
    await first.model.take([photo(3)])
    #expect(first.model.composer.hasPlace(at: 0) && !first.model.composer.goesWithPlace(at: 0))
    first.model.send(original: true, at: 0)
    first.close()
    let second = try await screen(talk, workspace)
    defer { second.close() }
    #expect(second.model.isOriginal(at: 0) && second.model.composer.goesWithPlace(at: 0))
    second.model.send(original: false, at: 0)
    #expect(second.model.hasOriginal(at: 0) && !second.model.composer.goesWithPlace(at: 0))
  }

  @Test func theOriginalIsKnownAfterTakingItBack() async throws {
    let (demo, workspace) = try await open()
    let (model, close) = try await screen(talk(workspace), workspace)
    defer { close() }
    await demo.daemon.turn { $0.line.isHeld = true }
    await model.take([photo(3)])
    model.send(original: true, at: 0)
    await model.send()
    try await eventually("it waits") { model.content.outbox.count == 1 }
    await model.takeBack(try #require(model.content.outbox.first))
    try await eventually("it is known") { model.isOriginal(at: 0) }
    let copy = try #require(model.composer.originals[model.attachments[0].blob]?.copy)
    model.send(original: false, at: 0)
    #expect(model.attachments == [copy])
    #expect(await workspace.ownFile(copy.blob) != nil)
  }
}

/// A tile keeps the picture that it has drawn, so it must stay with that picture (BR8-33).
@MainActor @Suite struct StripStays {
  private func ids(_ blobs: [Sha256]) -> [PictureStrip.Tile.ID] {
    PictureStrip.tiles(blobs.map { ShownFile(name: "\($0).jpg", blob: $0) }).map(\.id)
  }

  @Test func aTileGoesWithItsPicture() {
    let before = ids(["a", "b", "c"])
    let after = ids(["a", "c"])
    #expect(after == [before[0], before[2]] && !after.contains(before[1]))
    // The same picture twice is two tiles, and the first of them stays.
    let twice = ids(["a", "b", "a"])
    #expect(Set(twice).count == 3 && ids(["a", "b"]) == Array(twice.prefix(2)))
    let files = ["c", "a"].map { ShownFile(name: "\($0).jpg", blob: $0) }
    #expect(PictureStrip.tiles(files).map(\.index) == [0, 1])
  }
}

/// A tap opens the picture at once, whatever becomes of the others.
@MainActor @Suite struct ViewerOpens {
  private final class Host: StageHost {
    let link = LinkState.live
    let canApprove = true
    let thisDevice: DeviceId? = nil
    let fillsInMessages = true
    let here: Set<Sha256>
    let gate = Gate()
    /// Those that were fetched without anybody having asked for them.
    private(set) var unasked: [Sha256] = []
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    init(here: Set<Sha256>) { self.here = here }

    func name(of device: DeviceId) async -> String? { nil }
    func compose(_ request: ComposeRequest) async -> ComposeResult { .opened }
    func halfWritten(on card: CardId) async -> JSONObject? { nil }
    func keep(halfWritten words: JSONObject?, on card: CardId) async {}
    func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer {
      throw CancellationError()
    }
    func queue(_ mutation: Mutation) async throws {}
    func waiting(_ mutation: Mutation) -> AsyncStream<OutboxItem?> { AsyncStream { $0.finish() } }
    func now(_ mutation: Mutation) async throws -> JSONValue { .null }
    func read(_ path: String) async throws -> Data { throw CancellationError() }
    func atHome(_ mutation: Mutation) async throws {}
    func sendAgain(_ item: String) async throws {}
    func discard(_ item: String) async throws {}
    func keptView(_ id: ViewId) async -> ViewCopy? { nil }
    func keptViews() -> AsyncStream<[KeptView]?> { AsyncStream { $0.finish() } }
    func view(_ id: ViewId, rev: Int?, in thread: ThreadId) async throws -> ViewAnswer {
      throw CancellationError()
    }
    func keep(state: JSONObject, of view: ViewId) async {}
    func revisions(of view: ViewId) -> AsyncStream<Int?> { AsyncStream { $0.finish() } }
    func updateStatus() async throws -> UpdateStatus { throw CancellationError() }
    let updates = 0
    let isInSight = true
    func features() async throws -> [FeatureState] { [] }
    func suggestion(_ id: ProposalId) async throws -> ProposalRecord? { nil }
    func tasks(of bot: Slug) async throws -> TaskList { throw CancellationError() }
    func task(_ name: Slug, of bot: Slug) async throws -> TaskNote { throw CancellationError() }
    func browse(_ url: URL) async -> Bool { false }
    func restore() async throws -> RestoreView? { nil }
    func entriesLost(by restore: RestoreView) -> Int? { nil }
    func openLedger() async throws -> [ClientEntry] { [] }
    func ownFile(_ sha: Sha256) async -> Data? { here.contains(sha) ? Data(sha.utf8) : nil }
    func unaskedBlob(_ sha: Sha256) async throws -> Data {
      unasked.append(sha)
      return try await blob(sha)
    }
    func blob(_ sha: Sha256) async throws -> Data {
      if !here.contains(sha) { await gate.pass() }
      return Data(sha.utf8)
    }
    func viewerCopy(_ data: Data, named name: String) async throws -> URL {
      let place = folder.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
      try data.write(to: place.appending(path: name))
      return place.appending(path: name)
    }
  }

  @Test func withWhatIsHereAndTheRestComes() async throws {
    let host = Host(here: ["b", "c"])
    defer { try? FileManager.default.removeItem(at: host.folder) }
    let files = ["a", "b", "c", "d"].map { ShownFile(name: "\($0).jpg", blob: $0) }
    let viewer = PictureViewer()
    try await viewer.open(2, of: files, from: host)
    #expect(viewer.opened?.lastPathComponent == "c.jpg" && viewer.opening == nil)
    #expect(viewer.copies.map(\.lastPathComponent) == ["b.jpg", "c.jpg"])
    host.gate.open()
    try await eventually("the others came") {
      viewer.copies.map(\.lastPathComponent) == ["a.jpg", "b.jpg", "c.jpg", "d.jpg"]
    }
    // A large one that nobody has tapped is not fetched whole (BR8-40).
    #expect(host.unasked == ["a", "d"])
    let copies = viewer.copies
    viewer.opened = nil
    viewer.close()
    #expect(copies.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) })
    #expect(viewer.copies.isEmpty)
  }
}
