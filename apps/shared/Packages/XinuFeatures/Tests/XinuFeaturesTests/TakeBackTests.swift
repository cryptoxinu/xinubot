import Testing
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

  @Test func aMergedDraftKeepsItsSideQuestion() async throws {
    let (model, item) = try await queued("Compare the fares.", beside: false)
    model.composer.isBeside = true
    model.text = "How far is the dock?"
    await model.takeBack(item)
    #expect(model.text == "Compare the fares.\nHow far is the dock?" && model.composer.isBeside)
  }

  @Test func aLateTakeBackLeavesTheNextDraftAlone() async throws {
    let (model, item) = try await queued("How far is the dock?", beside: true)
    try await model.workspace.outbox.discard(item.id)
    model.text = "Compare the fares."
    await model.takeBack(item)
    #expect(model.text == "Compare the fares." && !model.composer.isBeside)
  }
}
