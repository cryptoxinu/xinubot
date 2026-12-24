import Foundation
import GRDB
import XinuProtocol

/// This device's unsent text of one thread.
public struct ComposerText: Sendable, Equatable {
  public var text: UnsentText
  /// The revision this text was made from.
  public var baseRev: Int
  /// It changed since the daemon last took it.
  public var dirty: Bool
  /// What the other device wrote at the same time.
  public var other: UnsentText?

  public static let empty = ComposerText(
    text: UnsentText(text: "", ranges: [], attachments: []), baseRev: 0, dirty: false, other: nil)
}

extension UnsentText {
  public var isEmpty: Bool { text.isEmpty && attachments.isEmpty }
}

extension Store {
  /// Takes an entry when its revision is higher than the one here. Returns whether it changed something. Only a page
  /// brings a counter: before a live entry an earlier one may have been missed.
  @discardableResult
  public func applyState(_ entries: [OwnerStateEntry], stateSeq: Int? = nil) async throws -> Bool {
    try await db.write { db in
      var changed = false
      for entry in entries {
        let known = try Int.fetchOne(
          db, sql: "SELECT rev FROM owner_state WHERE key = ?", arguments: [entry.key])
        if entry.rev > known ?? -1 {
          try put(entry, db)
          changed = true
        }
      }
      if let stateSeq {
        try db.execute(
          sql: "UPDATE link SET state_seq = max(state_seq, ?)", arguments: [stateSeq])
      }
      return changed
    }
  }

  func put(_ entry: OwnerStateEntry, _ db: Database) throws {
    try db.execute(
      sql: "INSERT OR REPLACE INTO owner_state (key, rev, json) VALUES (?, ?, ?)",
      arguments: [entry.key, entry.rev, try encoded(entry)])
    guard entry.key.hasPrefix("unsent:") else { return }
    try takeOver(entry, thread: String(entry.key.dropFirst("unsent:".count)), db)
  }

  /// The other device's text replaces an unchanged one here. When both changed, this device keeps its own and offers
  /// the other.
  private func takeOver(_ entry: OwnerStateEntry, thread: String, _ db: Database) throws {
    let theirs = try? decoded(UnsentText.self, encoded(entry.value))
    let row = try Row.fetchOne(
      db, sql: "SELECT * FROM composer WHERE thread_id = ?", arguments: [thread])
    let mine = try row.map(composer)
    let text = theirs ?? ComposerText.empty.text
    if let mine, mine.dirty {
      guard entry.rev > mine.baseRev else { return }
      let other = theirs.flatMap { $0 == mine.text || $0.isEmpty ? nil : $0 }
      try putComposer(
        ComposerText(text: mine.text, baseRev: entry.rev, dirty: true, other: other), thread, db)
    } else {
      try putComposer(
        ComposerText(text: text, baseRev: entry.rev, dirty: false, other: nil), thread, db)
    }
  }

  public func state(_ key: OwnerStateKey) async throws -> OwnerStateEntry? {
    try await db.read { try XinuStore.state($0, key) }
  }

  // MARK: Composer

  public func composer(_ thread: ThreadId) async throws -> ComposerText {
    try await db.read { db in
      try Row.fetchOne(db, sql: "SELECT * FROM composer WHERE thread_id = ?", arguments: [thread])
        .map(composer) ?? .empty
    }
  }

  /// Every change is kept here at once; the daemon gets it a second after typing stops.
  public func type(_ text: UnsentText, in thread: ThreadId) async throws {
    try await db.write { db in
      let row = try Row.fetchOne(
        db, sql: "SELECT * FROM composer WHERE thread_id = ?", arguments: [thread])
      var composer = try row.map(composer) ?? .empty
      guard composer.text != text else { return }
      composer.text = text
      composer.dirty = true
      try putComposer(composer, thread, db)
    }
  }

  /// The daemon took `text` as revision `rev`. Text typed since stays dirty.
  public func typed(_ text: UnsentText, took rev: Int, in thread: ThreadId) async throws {
    try await db.write { db in
      let row = try Row.fetchOne(
        db, sql: "SELECT * FROM composer WHERE thread_id = ?", arguments: [thread])
      guard var composer = try row.map(composer) else { return }
      composer.baseRev = max(rev, composer.baseRev)
      composer.dirty = composer.text != text
      try putComposer(composer, thread, db)
    }
  }

  /// What was typed is on its way now. The revision stays, and nothing of it is left to send.
  func emptyComposer(_ thread: ThreadId, _ db: Database) throws {
    let rev = try Int.fetchOne(
      db, sql: "SELECT base_rev FROM composer WHERE thread_id = ?", arguments: [thread])
    let empty = ComposerText.empty
    try putComposer(
      ComposerText(text: empty.text, baseRev: rev ?? 0, dirty: false, other: nil), thread, db)
  }

  public func threadsWithUnsentText() async throws -> [ThreadId] {
    try await db.read {
      try String.fetchAll($0, sql: "SELECT thread_id FROM composer WHERE dirty")
    }
  }

  public func dropOther(in thread: ThreadId) async throws {
    try await db.write {
      try $0.execute(
        sql: "UPDATE composer SET other = NULL WHERE thread_id = ?", arguments: [thread])
    }
  }

  private func composer(_ row: Row) throws -> ComposerText {
    ComposerText(
      text: try decoded(UnsentText.self, row["json"]), baseRev: row["base_rev"],
      dirty: row["dirty"],
      other: try (row["other"] as String?).map { try decoded(UnsentText.self, $0) })
  }

  private func putComposer(_ value: ComposerText, _ thread: String, _ db: Database) throws {
    try db.execute(
      sql:
        "INSERT OR REPLACE INTO composer (thread_id, base_rev, dirty, json, other) VALUES (?, ?, ?, ?, ?)",
      arguments: [
        thread, value.baseRev, value.dirty, try encoded(value.text), try value.other.map(encoded),
      ])
  }
}

func state(_ db: Database, _ key: String) throws -> OwnerStateEntry? {
  try String.fetchOne(db, sql: "SELECT json FROM owner_state WHERE key = ?", arguments: [key])
    .map { try decoded(OwnerStateEntry.self, $0) }
}
