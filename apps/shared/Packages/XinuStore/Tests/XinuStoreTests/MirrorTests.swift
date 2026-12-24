import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

@Suite struct MirrorTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  @Test func appliesEachEventOnceAndInOrder() async throws {
    try await store.apply([said(1, "a"), said(2, "b")])
    try await store.apply([said(1, "changed"), said(2, "changed"), said(3, "c")])
    let content = try await store.thread(thread)
    #expect(content.messages.map(\.blocks) == ["a", "b", "c"].map { [.text(TextBlock(text: $0))] })
    #expect(try await store.link().lastSeq == 3)
  }

  @Test func aHoleChangesNothing() async throws {
    await #expect(throws: StoreError.hole(expected: 2, got: 3)) {
      try await store.apply([said(1), said(3)])
    }
    #expect(try await store.link().lastSeq == 0)
    #expect(try await store.thread(thread).messages.isEmpty)
  }

  @Test func anUnknownEventIsKeptAndSkipped() async throws {
    try await store.apply([event(1, .unknown("later.thing", .object(["a": .integer(1)]))), said(2)])
    #expect(try await store.link().lastSeq == 2)
    #expect(try await store.everyText().contains("later.thing"))
  }

  @Test func theDaemonsCopyReplacesTheOneThatWaited() async throws {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: .message, route: "POST /threads/\(thread)/messages", threadId: thread),
      id: id, at: 1)
    #expect(try await store.thread(thread).outbox.count == 1)
    let mine = message(5, "Hi", role: .owner, op: id.uuidString.lowercased())
    try await store.apply([event(1, .messageCreated(MessageCreated(message: mine)))])
    #expect(try await store.thread(thread).outbox.isEmpty)
    #expect(try await store.thread(thread).messages == [mine])
  }

  @Test func blocksBuildAMessageBeforeItsRecordComes() async throws {
    let id = ulid("msg", 7)
    let block = MessageBlockDone(
      messageId: id, blockIndex: 1, block: .text(TextBlock(text: "second")))
    try await store.apply([event(1, .messageBlock(block))])
    let blocks = try await store.thread(thread).messages.first?.blocks
    #expect(blocks == [.text(TextBlock(text: "")), .text(TextBlock(text: "second"))])
  }

  @Test func storeOnDiskIsLeftOutOfBackups() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try Store(StoreLocation(folder: folder), of: "one")
    try store.close()
    let values = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
    #expect(values.isExcludedFromBackup == true)
    #expect(throws: StoreError.sealingUnavailable) {
      _ = try Store(StoreLocation(folder: folder, key: Data([1])), of: "one")
    }
  }
}

@Suite struct PurgeApplied {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  let canary = "canary-7431"

  /// A thread with the canary in message, card, composer, outbox and a file.
  private func filled() async throws -> Store {
    let store = try Store(StoreLocation(folder: folder), of: "one")
    try await store.replace(with: snapshot(threads: [threadRecord(), threadRecord(otherThread)]))
    let card = CardRecord(
      id: ulid("crd", 1), threadId: thread, state: .open, createdBy: .bot,
      body: .text(TextCard(markdown: canary)))
    try await store.apply([
      said(1, canary), event(2, .cardCreated(CardChanged(card: card))),
      said(3, "stays", in: otherThread),
    ])
    try await store.type(unsent(canary), in: thread)
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages", body: ["t": .string(canary)],
        threadId: thread), id: UUID(), at: 1)
    return store
  }

  @Test func theLiveEventLeavesOnlyIdsAndProof() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try await filled()
    #expect(try await store.everyText().contains(canary))
    let purge = purge(n: 4, refs: [thread], seqs: [1, 2])
    try await store.apply([event(4, .purgeApplied(purge), in: nil)])
    #expect(try await !store.everyText().contains(canary))
    #expect(try await store.thread(otherThread).messages.count == 1)
    let kept = ClientEntry(kind: .purge, id: "tmb_1", refs: [thread], proof: proof)
    #expect(try await store.ledger() == [kept])
    #expect(try await store.link().ledgerN == 4)
    try store.close()
    let bytes = try Data(contentsOf: folder.appending(path: "xinu.db"))
    #expect(bytes.range(of: Data(canary.utf8)) == nil)
  }

  @Test func aSnapshotIsNoShortcut() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try await filled()
    let purge = MissedEntry(
      kind: .purge, id: "tmb_1", refs: [thread], proof: proof, n: 8, seqs: [1, 2])
    let key = MissedEntry(kind: .key, id: "key_1", refs: ["key_1"], proof: proof, n: 9)
    try await store.replace(with: snapshot(seq: 90, ledgerN: 9, missed: [purge, key], threads: []))
    #expect(try await !store.everyText().contains(canary))
    #expect(try await store.ledger().map(\.id) == ["tmb_1", "key_1"])
    let link = try await store.link()
    #expect(link.ledgerN == 9 && link.lastSeq == 90)
  }

  private func purge(n: Int, refs: [String], seqs: [Int]) -> XinuProtocol.PurgeApplied {
    XinuProtocol.PurgeApplied(n: n, tombstoneId: "tmb_1", refs: refs, seqs: seqs, proof: proof)
  }
}
