import Foundation
import XinuProtocol
import XinuStore

public protocol Outbox: Sendable {
  /// Kept on this device first, then sent. Returns the `clientOpId`.
  @discardableResult
  func enqueue(_ mutation: Mutation) async throws -> UUID
  func observe() -> AsyncStream<[OutboxItem]>
  /// "Send again", and the tap on an item from before a restore.
  func resend(_ id: String) async throws
  func discard(_ id: String) async throws
  /// Takes a message that has not begun to leave back into the composer. False when it was too late.
  func takeBack(_ id: String, into thread: ThreadId) async throws -> Bool
}

struct StoreOutbox: Outbox {
  let store: Store
  let engine: SyncEngine
  let now: @Sendable () -> Date
  let lock: AppLock?

  func enqueue(_ mutation: Mutation) async throws -> UUID {
    let id = UUID()
    let time = now()
    let item = mutation.kind == .answer ? await reply(mutation, id) : mutation
    try await store.enqueue(item.said(at: time), id: id, at: time.millis)
    Task { await engine.flush() }
    return id
  }

  /// Only the daemon knows which question asks who is writing. Prove typed replies over the card and the
  /// complete answer, without asking for an opening from a notice or signing options supplied by a bot.
  @MainActor private func reply(_ item: Mutation, _ id: UUID) -> Mutation {
    guard let card = item.cardId, item.route == "POST /cards/\(card)/answer",
      case .object(let fields)? = item.body["answer"], fields.count == 1,
      case .string? = fields["text"],
      let prove = lock?.prover,
      let session = try? prove(id.uuidString.lowercased(), card, .object(fields))
    else { return item }
    var body = item.body
    body["session"] = session
    return Mutation(
      kind: item.kind, route: item.route, body: body, expiresAt: item.expiresAt,
      threadId: item.threadId, cardId: card)
  }

  func observe() -> AsyncStream<[OutboxItem]> { store.observeOutbox() }

  func resend(_ id: String) async throws {
    try await store.resend(id, at: now().millis)
    Task { await engine.flush() }
  }

  func discard(_ id: String) async throws {
    try await store.discard(id)
    // A file of it may still be on its way.
    Task { await engine.flush() }
  }

  func takeBack(_ id: String, into thread: ThreadId) async throws -> Bool {
    let isBack = try await store.takeBack(id, into: thread)
    if isBack { Task { await engine.flush() } }
    return isBack
  }
}
