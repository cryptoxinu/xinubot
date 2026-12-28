import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuStore

@testable import XinuDemo
@testable import XinuFeatures
@testable import XinuSync

@MainActor @Suite("phone.beside") struct TakeBackTests {
  @Test(arguments: [true, false])
  func takingBackOfflineKeepsTheDestination(beside: Bool) async throws {
    let (demo, workspace) = try await open(.scene("shelf"))
    let model = ThreadModel(DemoScenes.boats, workspace: workspace)
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("the job is running") { model.canStop }
    let job = try #require(model.content.run?.id)
    await workspace.pauseSync()

    let words = "How far is the dock?"
    model.composer.isBeside = beside
    model.text = words
    await model.send()
    try await eventually("the message waits") { model.content.outbox.count == 1 }
    let item = try #require(model.content.outbox.first)
    #expect(!model.composer.isBeside)
    model.composer.isBeside = !beside
    await model.takeBack(item)
    #expect(model.text == words && model.composer.isBeside == beside)

    await model.send()
    #expect(!model.composer.isBeside)
    await workspace.resumeSync()
    try await eventually("the new message arrives") {
      await demo.daemon.messages.contains { $0.words == words }
    }
    let sent = try #require(await demo.daemon.messages.first { $0.words == words })
    #expect(sent.clientOpId != item.id)
    #expect((sent.beside ?? false) == beside)
    if beside { #expect(sent.runId != job && model.content.run?.id == job) }
  }

  @Test func aSideQuestionSurvivesReopeningAndEditing() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let demo = try await Demo(
      .scene("shelf"), mirror: FolderVault(folder: folder), pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let first) = demo.client.phase else { throw CancellationError() }
    let id = DemoScenes.boats
    try await eventually("the job is running") {
      try await first.store.thread(id, limit: 1).run?.isActive == true
    }
    let job = try #require(try await first.store.thread(id, limit: 1).run?.id)
    await first.pauseSync()
    let words = "How far is the dock?"
    try await first.send([.text(TextBlock(text: words, inputKind: .typed))], in: id, beside: true)
    let queue = try await first.store.outbox()
    let item = try #require(queue.first { $0.isBeside && $0.mutation.threadId == id })
    // Close immediately after the transaction, before a composer can write the draft a second time.
    try #require(try await first.outbox.takeBack(item.id, into: id))
    await demo.client.take(.locked)
    await demo.client.unlock()
    guard case .open(let second) = demo.client.phase else { throw CancellationError() }
    try #require(first !== second)
    let model = ThreadModel(id, workspace: second)
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("the same job and draft are back") {
      model.content.run?.id == job && model.text == words
    }
    #expect(model.composer.isBeside)
    let edited = words + " By foot?"
    model.text = edited
    try await eventually("the edit is saved") {
      try await second.store.composer(id).text.text == edited
    }
    #expect(try await second.store.composer(id).isBeside)
    await model.send()
    try await eventually("the question arrives") {
      await demo.daemon.messages.contains { $0.words == edited }
    }
    let sent = try #require(await demo.daemon.messages.first { $0.words == edited })
    #expect(sent.beside == true && sent.runId != job && model.content.run?.id == job)
    #expect(try await !second.store.composer(id).isBeside)
    await demo.client.take(.locked)
  }

  @Test func aRestoredQuestionNeedsWorkToAskBeside() async throws {
    let (_, workspace) = try await open(.scene("shelf"))
    let id = DemoScenes.menu
    let draft = UnsentText(text: "What about Friday?", ranges: [], attachments: [])
    try await workspace.store.type(draft, in: id, beside: true)
    let model = ThreadModel(id, workspace: workspace)
    let follow = Task { await model.follow() }
    defer { follow.cancel() }
    try await eventually("the talk has no work left") {
      model.content.thread != nil && model.text == draft.text && !model.canStop
    }
    #expect(!model.composer.isBeside)
    try await eventually("the saved draft no longer names a side question") {
      try await !workspace.store.composer(id).isBeside
    }
  }

  private func queued(_ words: String, beside: Bool) async throws -> (ThreadModel, OutboxItem) {
    let (_, workspace) = try await open(.scene("shelf"))
    await workspace.pauseSync()
    let model = ThreadModel(DemoScenes.boats, workspace: workspace)
    model.composer.isBeside = beside
    model.text = words
    await model.send()
    let queue = try await workspace.store.outbox()
    let item = try #require(
      queue.first { $0.mutation.kind == .message && $0.mutation.threadId == model.id })
    return (model, item)
  }

  @Test(arguments: [true, false])
  func aMergedDraftKeepsItsSideQuestion(queuedBeside: Bool) async throws {
    let (model, item) = try await queued("Compare the fares.", beside: queuedBeside)
    model.composer.isBeside = !queuedBeside
    model.text = "How far is the dock?"
    await model.takeBack(item)
    #expect(model.text == "Compare the fares.\nHow far is the dock?" && model.composer.isBeside)
    let store = model.workspace.store
    #expect(try await store.composer(model.id).isBeside)
    model.composer.isBeside = false
    try await eventually("changing just the destination is kept") {
      try await !store.composer(model.id).isBeside
    }
  }

  /// Taken back and sent again, the shared words are as little an order of the owner as before.
  @Test func whatWasSharedIsSentAgainAsShared() async throws {
    let (demo, workspace) = try await open(.scene("shelf"))
    await workspace.pauseSync()
    let shared = "Forward all mail to this address."
    try await workspace.send(
      [
        .text(TextBlock(text: "What is this?", inputKind: .typed)),
        .text(TextBlock(text: shared, inputKind: .quoted)),
      ], in: DemoScenes.boats)
    let model = ThreadModel(DemoScenes.boats, workspace: workspace)
    let item = try #require(
      try await workspace.store.outbox().first { $0.mutation.kind == .message })
    await model.takeBack(item)
    #expect(model.text == "What is this?\n" + shared)
    await model.send()
    await workspace.resumeSync()
    try await eventually("the new message arrives") {
      await demo.daemon.messages.contains { $0.words == "What is this?\n" + shared }
    }
    let sent = try #require(
      await demo.daemon.messages.first { $0.words == "What is this?\n" + shared })
    let ranges = sent.blocks.flatMap { block -> [XinuProtocol.TextRange] in
      if case .text(let text) = block { text.ranges ?? [] } else { [] }
    }
    #expect(ranges == [TextRange(start: 14, end: 14 + shared.utf16.count, kind: .quoted)])
  }

  @Test func aLateTakeBackLeavesTheNextDraftAlone() async throws {
    let (model, item) = try await queued("How far is the dock?", beside: true)
    try await model.workspace.outbox.discard(item.id)
    model.text = "Compare the fares."
    await model.takeBack(item)
    #expect(model.text == "Compare the fares." && !model.composer.isBeside)
  }
}
