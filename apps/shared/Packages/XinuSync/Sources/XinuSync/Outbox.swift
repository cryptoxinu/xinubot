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
  /// Takes a message out that has not begun to leave, and leaves its files for the composer. False when it was too late.
  func takeBack(_ id: String) async throws -> Bool
}

struct StoreOutbox: Outbox {
  let store: Store
  let engine: SyncEngine
  let now: @Sendable () -> Date

  func enqueue(_ mutation: Mutation) async throws -> UUID {
    let id = UUID()
    try await store.enqueue(mutation, id: id, at: now().millis)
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

  func takeBack(_ id: String) async throws -> Bool {
    let isBack = try await store.takeBack(id)
    if isBack { Task { await engine.flush() } }
    return isBack
  }
}
