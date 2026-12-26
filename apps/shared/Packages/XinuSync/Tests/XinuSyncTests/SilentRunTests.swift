import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// A run that ended without a word of the bot. The owner is told of it, so it can be read like an answer.
@MainActor @Suite struct SilentRunTests {
  let daemon = FakeDaemon()
  let other = "thr_01JZ0000000000000000000002"

  private func ask(_ id: MessageId, _ run: RunId) async {
    await daemon.add(
      message: MessageRecord(
        id: id, threadId: thread, role: .owner, source: .owner,
        blocks: [.text(TextBlock(text: "And the train?", inputKind: .typed))], deviceId: "dev_1",
        runId: run, origin: .owner, createdAt: 5))
  }

  @Test(arguments: [false, true])
  func aRunThatFailedWithoutAWordIsReadOnEveryDevice(afterAnAnswer: Bool) async throws {
    for id in [thread, other] { await daemon.add(thread: plainThread(id)) }
    let there = try await Device(daemon, id: "dev_2")
    let phone = try await Device(daemon, id: "dev_1").open()
    let second = try await there.open()
    if afterAnAnswer { await daemon.add(message: await botMessage("The first.", daemon)) }
    await ask("msg_01JZ0000000000000000000009", "run_1")
    await daemon.run("run_1", .running, in: thread)
    await daemon.run("run_1", .failed, in: thread)
    let end = try #require(await daemon.log.last?.seq)
    for workspace in [phone, second] {
      try await eventually("it ended") {
        try await workspace.store.thread(thread).run?.state == .failed
      }
    }
    there.notifier.show(.init(id: thread, title: "", body: ""))

    // Read until just before its end.
    await phone.ownerState.read(thread, upTo: end - 1)
    try await eventually("marked") {
      await second.ownerState.get(.read(thread: thread))?.rev == 1
    }
    var said = await botMessage("Everything before this was looked at.", daemon)
    said.threadId = other
    await daemon.add(message: said)
    try await eventually("looked at") { try await second.store.thread(other).messages.count == 1 }
    #expect(there.notifier.delivered() == [thread], "nobody has seen that it failed")

    let last = try #require(try await phone.store.thread(thread).lastSeq)
    #expect(last == end)
    await phone.ownerState.read(thread, upTo: last)
    try await eventually("its notice goes") { there.notifier.delivered().isEmpty }
    for workspace in [phone, second] { await workspace.close() }
  }

  /// The end of a run that has answered is no news.
  @Test func aRunWithWordsIsReadWithThem() async throws {
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await ask("msg_01JZ0000000000000000000009", "run_1")
    var said = await botMessage("At nine.", daemon)
    said.runId = "run_1"
    await daemon.add(message: said)
    let answered = try #require(await daemon.log.last?.seq)
    await daemon.run("run_1", .succeeded, in: thread)
    try await eventually("it ended") {
      try await workspace.store.thread(thread).run?.state == .succeeded
    }
    #expect(try await workspace.store.thread(thread).lastSeq == answered)
    await workspace.close()
  }
}
