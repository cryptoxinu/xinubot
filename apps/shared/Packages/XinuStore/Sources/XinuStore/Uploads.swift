import Foundation
import GRDB
import XinuProtocol

/// What the messages that wait still need before they can leave.
public struct WaitingFiles: Sendable, Equatable {
  /// Files that the daemon does not have yet, in the order of the messages, each once.
  public var needed: [Sha256] = []
  /// Files of the same messages that it has.
  public var up: Set<Sha256> = []
}

extension Store {
  /// The daemon lets a device name a file for a day after its upload. An hour less leaves time for the message itself.
  static let uploadAge: Millis = 23 * 60 * 60 * 1000

  /// The bytes for an upload: a file, or the bytes themselves where nothing may lie on the disk.
  public enum OwnFile: Sendable, Equatable {
    case disk(URL)
    case memory(Data)
  }

  public func ownFile(_ sha: Sha256) -> OwnFile? {
    files.place(of: sha).map(OwnFile.disk) ?? files.read(sha).map(OwnFile.memory)
  }

  /// Without the bytes here the daemon has them already: the file came from another device.
  public func waitingFiles(at now: Millis) async throws -> WaitingFiles {
    try await db.write { [files] db in
      try expire(at: now, db)
      let epoch = try XinuStore.link(db).epoch
      let items = try XinuStore.outbox(
        db, where: "kind = 'message' AND state IN ('queued', 'sending') AND epoch = ?", [epoch])
      var waiting = WaitingFiles()
      for sha in items.flatMap(\.files) {
        if try isUp(sha, at: now, db) || !files.holds(sha) {
          waiting.up.insert(sha)
        } else if !waiting.needed.contains(sha) {
          waiting.needed.append(sha)
        }
      }
      return waiting
    }
  }

  /// The daemon answered that it has the file.
  public func uploaded(_ sha: Sha256, at now: Millis) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO uploads (sha256, at) VALUES (?, ?)", arguments: [sha, now])
    }
  }

  /// The daemon does not know a file that it had, as after a purge or a restore. Returns whether one of them was
  /// counted as uploaded, so that bringing them once more can help.
  public func forgetUploads(of item: OutboxItem) async throws -> Bool {
    try await db.write { [files] db in
      var changed = false
      for sha in Set(item.files) where files.holds(sha) {
        try db.execute(sql: "DELETE FROM uploads WHERE sha256 = ?", arguments: [sha])
        if db.changesCount > 0 { changed = true }
      }
      return changed
    }
  }

  /// The daemon does not take a file, so no message can go that names it.
  public func refuse(naming sha: Sha256, error: ErrorCode, maxBytes: Int? = nil) async throws {
    try await db.write { db in
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'refused', last_error = ?, max_bytes = ?
          WHERE kind = 'message' AND state IN ('queued', 'sending') AND instr(body, ?)
          """, arguments: [error.rawValue, maxBytes, sha])
    }
  }

  /// Takes copies away that no message and no unsent text needs: the original of a picture that goes as a copy, or a
  /// file that was removed again.
  public func dropUnnamed(_ names: some Sequence<Sha256> & Sendable) async throws {
    try await db.read { [files] db in
      for sha in names where try !isNamed(sha, db) { files.dropOwn(sha) }
    }
  }

  func isUp(_ sha: Sha256, at now: Millis, _ db: Database) throws -> Bool {
    try Bool.fetchOne(
      db, sql: "SELECT EXISTS (SELECT 1 FROM uploads WHERE sha256 = ? AND at > ?)",
      arguments: [sha, now - Self.uploadAge]) ?? false
  }

  /// What is too old, and a decision past its approval, goes no more.
  func expire(at now: Millis, _ db: Database) throws {
    try db.execute(
      sql: """
        UPDATE outbox SET state = 'expired'
        WHERE state IN ('queued', 'sending') AND (created_at < ? OR expires_at <= ?)
        """, arguments: [now - OutboxLimits.age, now])
    try db.execute(sql: "DELETE FROM uploads WHERE at <= ?", arguments: [now - Self.uploadAge])
  }
}
