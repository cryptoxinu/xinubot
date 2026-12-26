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

  func enqueue(_ mutation: Mutation) async throws -> UUID {
    let id = UUID()
    let time = now()
    try await store.enqueue(mutation.said(at: time), id: id, at: time.millis)
    Task { await engine.flush() }
    return id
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
