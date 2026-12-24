import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

private let route = "POST /threads/\(thread)/messages"
private let hour: Millis = 3_600_000

@Suite struct OutboxTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  private func add(
    _ kind: Mutation.Kind = .message, at now: Millis = 0, expiresAt: Millis? = nil
  ) async throws -> String {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: kind, route: route, expiresAt: expiresAt, threadId: thread), id: id, at: now)
    return id.uuidString.lowercased()
  }

  @Test func everyTryHasTheSameId() async throws {
    let id = try await add()
    let first = try #require(try await store.nextToSend(at: 1))
    let second = try #require(try await store.nextToSend(at: 2))
    #expect(first.id == id && second.id == id)
    #expect(second.mutation.body["clientOpId"] == .string(id))
  }

  @Test func aRestartKeepsTheList() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.replace(with: snapshot())
    try await first.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 0)
    let id = try await first.nextToSend(at: 1)?.id
    try first.close()
    let second = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await second.nextToSend(at: 2)?.id == id)
  }

  @Test func whatIsTooOldExpires() async throws {
    let id = try await add()
    let decision = try await add(.decision, at: 48 * hour, expiresAt: 49 * hour)
    #expect(try await store.nextToSend(at: 48 * hour + 1)?.id == decision)
    #expect(try await store.nextToSend(at: 49 * hour) == nil)
    #expect(try await store.outbox().map(\.state) == [.expired, .expired])
    try await store.resend(id, at: 50 * hour)
    try await store.resend(decision, at: 50 * hour)
    #expect(try await store.nextToSend(at: 50 * hour)?.id == id)
    #expect(try await store.outbox().last?.state == .expired)
  }

  @Test func anEpochChangeHoldsMessagesAndEndsDecisions() async throws {
    let message = try await add()
    _ = try await add(.decision)
    try await store.replace(with: snapshot(epoch: 2))
    #expect(try await store.outbox().map(\.state) == [.held, .expired])
    #expect(try await store.nextToSend(at: 1) == nil)
    try await store.resend(message, at: 2)
    #expect(try await store.nextToSend(at: 3)?.id == message)
  }

  @Test func aDecisionLeavesOnceItsCardIsClosed() async throws {
    func card(_ id: CardId, _ state: CardState) -> CardRecord {
      CardRecord(
        id: id, threadId: thread, state: state, createdBy: .bot,
        body: .text(TextCard(markdown: "Hi")))
    }
    func decide(_ card: CardId) async throws -> String {
      let id = UUID()
      try await store.enqueue(
        Mutation(kind: .decision, route: "POST /actions/act_1/decision", cardId: card), id: id,
        at: 0)
      return id.uuidString.lowercased()
    }
    try await store.replace(
      with: snapshot(cards: [card("crd_1", .open), card("crd_2", .resolved)]))
    try await store.settle(decide("crd_2"), .accepted)
    #expect(try await store.outbox().isEmpty)
    try await store.settle(decide("crd_1"), .accepted)
    #expect(try await store.outbox().map(\.state) == [.accepted])
  }

  @Test func theListHasAnEnd() async throws {
    for _ in 0..<OutboxLimits.items { _ = try await add() }
    await #expect(throws: OutboxError.full) { _ = try await add() }
  }
}

@Suite struct OwnerOfTheStore {
  @Test func aStoreOpensOnlyForItsPairing() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 0)
    try first.close()
    #expect(throws: StoreError.anotherPairing) {
      try Store(StoreLocation(folder: folder), of: "two")
    }
    #expect(try await Store(StoreLocation(folder: folder), of: "one").outbox().count == 1)
  }

  @Test func aNewDeviceIdCountsOnceAndNeedsNoRoom() async throws {
    let store = try Store(.memory, of: "one")
    try await store.speak(as: "dev_1", at: 0)
    #expect(try await store.outbox().isEmpty)
    for _ in 0..<OutboxLimits.items {
      try await store.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 0)
    }
    for _ in 0..<2 { try await store.speak(as: "dev_2", at: 0) }
    let revokes = try await store.outbox().map(\.mutation.route).filter { $0 != route }
    #expect(revokes == ["POST /devices/dev_1/revoke"])
  }
}

@Suite struct ComposerTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  @Test func neitherTextIsLost() async throws {
    try await store.type(unsent("mine"), in: thread)
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    let composer = try await store.composer(thread)
    #expect(composer.text.text == "mine" && composer.other?.text == "theirs")
    #expect(composer.baseRev == 3 && composer.dirty)
  }

  @Test func anUnchangedTextFollowsTheOtherDevice() async throws {
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    #expect(try await store.composer(thread).text.text == "theirs")
    try await store.applyState([unsentEntry(nil, rev: 4, stateSeq: 2)])
    #expect(try await store.composer(thread).text.isEmpty)
    try await store.applyState([unsentEntry("late", rev: 2, stateSeq: 3)])
    #expect(try await store.composer(thread).text.isEmpty)
  }

  @Test func textTypedSinceStaysDirty() async throws {
    try await store.type(unsent("one"), in: thread)
    try await store.type(unsent("one two"), in: thread)
    try await store.typed(unsent("one"), took: 1, in: thread)
    #expect(try await store.composer(thread).dirty)
    try await store.typed(unsent("one two"), took: 2, in: thread)
    #expect(try await !store.composer(thread).dirty)
  }

  @Test func aLostFrameIsStillAskedFor() async throws {
    try await store.applyState([unsentEntry("a", rev: 1, stateSeq: 1)], stateSeq: 1)
    try await store.applyState([unsentEntry("b", rev: 2, stateSeq: 2)])
    #expect(try await store.link().stateSeq == 1)
  }
}
