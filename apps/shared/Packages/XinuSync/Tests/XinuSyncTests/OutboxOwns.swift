import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore

@testable import XinuSync

/// The way of the fake daemon, on which the word that a transfer is over takes as long as a test wants.
private final class SlowEnd: Transport {
  private let inner: any Transport
  private let state = Mutex<(ends: Int, waiting: CheckedContinuation<Void, Never>?)>((0, nil))
  init(_ inner: any Transport) { self.inner = inner }
  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }
  /// How often a transfer was said to be over.
  var ends: Int { state.withLock { $0.ends } }
  func letGo() {
    state.withLock {
      defer { $0.waiting = nil }
      return $0.waiting
    }?.resume()
  }

  func send(_ request: WireRequest) async throws -> WireAnswer { try await inner.send(request) }
  func open(_ request: WireRequest) async throws -> any Socket { try await inner.open(request) }
  func upload(
    _ request: WireRequest, _ file: Store.OwnFile, name: String, nonce: String,
    share: @escaping @Sendable (Double) -> Void
  ) async throws -> (answer: WireAnswer, nonce: String) {
    try await inner.upload(request, file, name: name, nonce: nonce, share: share)
  }
  /// Only the first one is held.
  func endUpload(_ name: String) async {
    await withCheckedContinuation { end in
      let isHeld = state.withLock {
        $0.ends += 1
        guard $0.ends == 1 else { return false }
        $0.waiting = end
        return true
      }
      if !isHeld { end.resume() }
    }
  }
}

/// After Send the outbox owns the files: whatever happens then ends in one message with all of them, or in none and a
/// plain word about it (L48, rules 2, 5 and 6).
@MainActor @Suite(.closesFirst) struct OutboxOwns {
  let daemon = FakeDaemon()
  let folder = Opened.folder()

  private func device(_ clock: any Clock<Duration> = QuickClock()) async throws -> Device {
    await daemon.add(thread: plainThread())
    return try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder), clock: clock)
  }

  private func files(_ count: Int, _ workspace: Workspace) async throws -> [MessageBlock] {
    var blocks: [MessageBlock] = []
    for number in 0..<count {
      blocks.append(
        .attachment(
          try await workspace.attach(
            Data("picture \(number)".utf8), name: "\(number).jpg", mediaType: "image/jpeg")))
    }
    return blocks
  }

  private func words(_ text: String) -> MessageBlock {
    .text(TextBlock(text: text, inputKind: .typed))
  }

  @Test func twelveGoAFewAtATimeAndMakeOneMessage() async throws {
    let workspace = try await device().open()
    await daemon.turn { $0.line.isHeld = true }
    let blocks = try await files(12, workspace)
    try await workspace.send(blocks, in: thread)
    try await eventually("some are on their way") {
      await daemon.line.begun == Transfers.Room.link.up
    }
    #expect(await daemon.messages.isEmpty)
    try await eventually("each says how far it is") {
      workspace.shares.bySha.count == Transfers.Room.link.up
    }
    await daemon.letFilesGo()
    try await eventually("one message") { await daemon.messages.count == 1 }
    #expect(await daemon.messages.first?.blocks == blocks)
    #expect(await daemon.line.most == Transfers.Room.link.up)
    #expect(await daemon.taken.count == 12)
    await workspace.close()
  }

  @Test func theSameBytesTwiceAreTwoItemsAndOneUpload() async throws {
    let workspace = try await device().open()
    let data = Data("one picture".utf8)
    let first = try await workspace.attach(data, name: "a.jpg", mediaType: "image/jpeg")
    let second = try await workspace.attach(data, name: "b.jpg", mediaType: "image/jpeg")
    try await workspace.send([.attachment(first), .attachment(second)], in: thread)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.messages.first?.blocks == [.attachment(first), .attachment(second)])
    #expect(await daemon.taken == [first.blob])
    await workspace.close()
  }

  /// A film on a slow line holds up its own talk and nothing else.
  @Test func aLargeFileHoldsUpOnlyItsOwnTalk() async throws {
    let other = "thr_01JZ0000000000000000000002"
    let workspace = try await device().open()
    await daemon.add(thread: plainThread(other))
    await daemon.turn { $0.line.isHeld = true }
    let film = try await files(1, workspace)
    try await workspace.send(film, in: thread)
    try await workspace.send([words("what is this?")], in: thread)
    try await workspace.send([words("elsewhere")], in: other)
    try await eventually("the other talk goes on") { await daemon.messages.count == 1 }
    #expect(await daemon.messages.first?.threadId == other)
    try await eventually("the film and what was said behind it wait") {
      try await workspace.store.outbox().map(\.state) == [.queued, .queued]
    }
    await daemon.letFilesGo()
    try await eventually("both are there") { await daemon.messages.count == 3 }
    #expect(await daemon.messages.dropFirst().map(\.blocks) == [film, [words("what is this?")]])
    await workspace.close()
  }

  enum Trouble: CaseIterable {
    case takenBack, purged, restored, ended, lostAnswer, forgotten
  }

  @Test(arguments: Trouble.allCases)
  func whateverHappensItIsOneMessageOrNone(_ trouble: Trouble) async throws {
    let device = try await device()
    var workspace = try await device.open()
    await daemon.turn { $0.line.isHeld = true }
    let blocks = try await files(3, workspace)
    try await workspace.send(blocks, in: thread)
    try await eventually("they are on their way") { await daemon.line.begun == 3 }
    let item = try #require(try await workspace.store.outbox().first)
    switch trouble {
    case .takenBack: try await workspace.outbox.discard(item.id)
    case .purged:
      await daemon.append(
        .purgeApplied(
          PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: [thread], seqs: [])),
        in: nil)
      try await eventually("it is gone here") { try await workspace.store.outbox().isEmpty }
    case .restored:
      await daemon.restore(for: "dev_1")
      await workspace.retry()
      try await eventually("it waits for a tap") {
        try await workspace.store.outbox().map(\.state) == [.held]
      }
    case .ended:
      await workspace.close()
      let again = device.relaunched()
      await again.client.start()
      guard case .open(let later) = again.client.phase else { throw CancellationError() }
      workspace = later
    case .lostAnswer: await daemon.turn { $0.lostRoutes = ["/messages": 2] }
    case .forgotten: break
    }
    await daemon.letFilesGo()
    let isOne = [.ended, .lostAnswer, .forgotten].contains(trouble)
    if isOne {
      try await eventually("it arrives") { await daemon.messages.count == 1 }
      try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    }
    if trouble == .forgotten {
      // The host lost a file, as after a purge there. The same picture is sent once more.
      guard case .attachment(let file) = blocks[0] else { return }
      await daemon.lose(file.blob)
      let same = try await files(1, workspace)
      try await workspace.send(same, in: thread)
      try await eventually("it is brought again") { await daemon.messages.count == 2 }
      #expect(await daemon.blob(file.blob) != nil)
    } else {
      #expect(await daemon.messages.count == (isOne ? 1 : 0))
    }
    for message in await daemon.messages {
      for case .attachment(let file) in message.blocks {
        #expect(await daemon.blob(file.blob) != nil)
      }
    }
    if trouble == .restored {
      try await workspace.outbox.resend(item.id)
      try await eventually("the tap sends it") { await daemon.messages.count == 1 }
    }
    await workspace.close()
  }

  /// The last file is up, and before its own task says so to the outbox something else looks at what the messages need.
  /// That look finds nothing to carry any more. The message goes all the same.
  @Test func aLookAtTheRightMomentHoldsNoMessageBack() async throws {
    await daemon.add(thread: plainThread())
    let way = SlowEnd(daemon.transport)
    let workspace = try await Device(
      daemon, id: "dev_1", mirror: FolderVault(folder: folder), way: way
    ).open()
    // An app that is just live sends what waits. That is over when a message has gone, and hides nothing here.
    try await workspace.send([words("before")], in: thread)
    try await eventually("nothing is left of the start") {
      let isEmpty = try await workspace.store.outbox().isEmpty
      return await daemon.messages.count == 1 && isEmpty
    }
    let blocks = try await files(1, workspace)
    try await workspace.send(blocks, in: thread)
    try await eventually("the file is up") { way.ends == 1 }
    await workspace.uploads.look()
    try await eventually("the look has ended its task") { way.ends == 2 }
    way.letGo()
    try await eventually("it arrives") { await daemon.messages.last?.blocks == blocks }
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    await workspace.close()
  }

  @Test func afterADayItIsNotSentAndCanBeTriedAgain() async throws {
    let workspace = try await device().open()
    await workspace.pauseSync()
    try await workspace.send(try await files(1, workspace), in: thread)
    let (store, now) = (workspace.store, Date().millis)
    let day: Millis = 24 * 60 * 60 * 1000
    #expect(try await store.waitingFiles(at: now + day - 60_000).needed.count == 1)
    #expect(try await store.waitingFiles(at: now + day + 60_000).needed.isEmpty)
    let item = try #require(try await store.outbox().first)
    #expect(item.state == .expired)
    #expect(item.files.allSatisfy { store.file($0) != nil })
    try await store.resend(item.id, at: now + 2 * day)
    #expect(try await store.waitingFiles(at: now + 2 * day + 60_000).needed == item.files)
    await workspace.close()
  }

  /// Without a network, or swiped away in the next moment, the owner hears of it though nobody opens the app.
  @Test func whatHasNotLeftIsToldByThisDevice() async throws {
    let device = try await device()
    let workspace = try await device.open()
    await workspace.pauseSync()
    try await workspace.send([words("Mail Mira the report")], in: thread)
    try await eventually("a notice is set") {
      device.notifier.pending().contains(OwnNotices.unsentId)
    }
    await workspace.resumeSync()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    try await eventually("and is told no more") {
      !device.notifier.pending().contains(OwnNotices.unsentId)
    }
    await workspace.close()
  }

  /// The app leaves the screen with a message on its way. That still goes out, and then the app stands still.
  @Test func leavingTheAppFinishesTheMessage() async throws {
    // The time that the app gives itself is not shortened here.
    let device = try await device(ContinuousClock())
    let workspace = try await device.open()
    await daemon.turn { $0.line.isHeld = true }
    try await workspace.send(try await files(2, workspace), in: thread)
    try await eventually("on their way") { await daemon.line.begun == 2 }
    await device.client.take(.sleep)
    await daemon.letFilesGo()
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    try await eventually("nothing is connected") { await !daemon.isWatched }
    await device.client.take(.active)
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
  }

  enum Ending: CaseIterable {
    case fileFirst, answerFirst, ownerIsBack
  }

  /// The app left the screen with a picture on its way, and the owner answers a notice meanwhile. Whichever ends first
  /// leaves the line to the other (BR8-23).
  @Test(arguments: Ending.allCases)
  func aFileAndTheAnswerOfANoticeLeaveEachOtherTheLine(_ ending: Ending) async throws {
    let device = try await device(ContinuousClock())
    let workspace = try await device.open()
    await daemon.turn {
      $0.line.isHeld = true
      $0.holds = "/sample"
      $0.beside = { _, path, _ in path.hasPrefix("/sample") ? Data("{}".utf8) : nil }
    }
    let asked = { await daemon.seen.filter { $0.path == "/sample/crd_1/no" }.count }
    try await workspace.send(try await files(1, workspace), in: thread)
    try await eventually("it is on its way") { await daemon.line.begun == 1 }
    await device.client.take(.sleep)
    try await eventually("the app has asked for time") {
      device.session.awake.withLock { $0 } == 1
    }
    let answer = Task {
      try await device.client.carry(Mutation(kind: .denial, route: "POST /sample/crd_1/no"))
    }
    try await eventually("the answer is on its way") { await asked() == 1 }
    switch ending {
    case .fileFirst:
      await daemon.letFilesGo()
      try await eventually("the app has given its time back") {
        device.session.awake.withLock { $0 } == 0
      }
      #expect(await daemon.messages.count == 1)
      #expect(await daemon.isWatched)
      await daemon.letGo()
    case .answerFirst:
      await daemon.letGo()
      _ = try await answer.value
      #expect(await daemon.isWatched)
      await daemon.letFilesGo()
    case .ownerIsBack:
      await device.client.take(.active)
      await daemon.letGo()
      _ = try await answer.value
      await daemon.letFilesGo()
    }
    #expect(try await answer.value)
    try await eventually("the picture arrives") { await daemon.messages.count == 1 }
    #expect(await asked() == 1, "it did not have to go twice")
    #expect(await daemon.line.begun == 1, "nor did the picture")
    if ending == .ownerIsBack {
      #expect(workspace.link.isLive)
    } else {
      try await eventually("nothing is connected") { await !daemon.isWatched }
    }
    await workspace.close()
  }

  @Test func whatTheHostDoesNotTakeIsSaid() async throws {
    let workspace = try await device().open()
    await daemon.turn {
      $0.refusals["/blobs"] = ErrorBody(code: .diskLow, message: "full", retryable: false)
    }
    try await workspace.send(try await files(2, workspace), in: thread)
    try await eventually("refused") {
      try await workspace.store.outbox().first?.state == .refused
    }
    #expect(try await workspace.store.outbox().first?.lastError == .diskLow)
    #expect(await daemon.messages.isEmpty)
    await workspace.close()
  }
}
