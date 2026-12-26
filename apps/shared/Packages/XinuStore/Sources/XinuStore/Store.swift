import Foundation
import GRDB
import XinuPlatform
import XinuProtocol

public enum StoreError: Error, Equatable {
  /// An event is missing between the cursor and this one. The client closes its stream and syncs.
  case hole(expected: Int, got: Int)
  /// The location asks for a sealed database, which lane L35a adds. It is never opened unsealed instead.
  case sealingUnavailable
  /// The database was made for another pairing. It is never opened under this one.
  case anotherPairing
}

/// The database of this device: a mirror of the daemon's log, and four tables that outlive it (`outbox`, `ledger`,
/// `composer`, `link`).
public final class Store: Sendable {
  let db: DatabaseQueue
  let files: Files

  /// The pairing that a store belonged to until this device went on with a daemon that has another key, and who speaks for
  /// it now.
  public struct Move: Sendable {
    let from: PairingId
    let device: DeviceId
    let epoch: Int
    let isProven: Bool
    public init(from: PairingId, device: DeviceId, epoch: Int, isProven: Bool = true) {
      self.from = from
      self.device = device
      self.epoch = epoch
      self.isProven = isProven
    }
  }

  /// With a move the store of the earlier pairing goes on under this one, and the mirror of the earlier daemon goes. When
  /// the daemon proved that it is the same after a restore, what the owner wrote and what was removed stay. Otherwise
  /// only the owner's own unsent words do, to be read and copied here.
  public init(_ location: StoreLocation, of pairing: PairingId, moving: Move? = nil) throws {
    guard location.key == nil else { throw StoreError.sealingUnavailable }
    var configuration = Configuration()
    configuration.prepareDatabase { db in
      // What is purged must not stay readable in a freed page.
      try db.execute(sql: "PRAGMA secure_delete = ON")
    }
    if let folder = location.folder {
      try Self.prepare(folder)
      db = try DatabaseQueue(
        path: folder.appending(path: "xinu.db").path(percentEncoded: false),
        configuration: configuration)
    } else {
      db = try DatabaseQueue(configuration: configuration)
    }
    files = try Files(location.folder)
    try Self.migrator.migrate(db)
    try db.write { db in
      try db.execute(
        sql: "UPDATE link SET pairing = ? WHERE pairing IS NULL", arguments: [pairing])
      if let moving, try String.fetchOne(db, sql: "SELECT pairing FROM link") == moving.from {
        try take(over: moving, as: pairing, db)
        // No talk of the earlier daemon stays, a file that was looked at included. In here, so that a crash repeats it.
        try files.dropSeen()
      }
      guard try String.fetchOne(db, sql: "SELECT pairing FROM link") == pairing else {
        throw StoreError.anotherPairing
      }
    }
    try dropForgottenFiles()
  }

  /// Every file made in the folder later, the journal included, takes over its protection.
  private static func prepare(_ folder: URL) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var folder = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
  }

  public func close() throws {
    files.closeViewer()
    try db.close()
  }

  private static var migrator: DatabaseMigrator {
    var migrator = DatabaseMigrator()
    migrator.registerMigration("1") { db in
      try db.execute(
        sql: """
          CREATE TABLE threads (id TEXT PRIMARY KEY, json TEXT NOT NULL);
          CREATE TABLE events (seq INTEGER PRIMARY KEY, thread_id TEXT, type TEXT NOT NULL, json TEXT);
          CREATE INDEX events_thread ON events (thread_id, seq);
          CREATE TABLE messages (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, position TEXT NOT NULL, seq INTEGER, role TEXT NOT NULL,
            client_op_id TEXT, json TEXT NOT NULL);
          CREATE INDEX messages_thread ON messages (thread_id, position);
          CREATE TABLE cards (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, position TEXT NOT NULL, seq INTEGER, kind TEXT NOT NULL,
            state TEXT NOT NULL, json TEXT NOT NULL);
          CREATE INDEX cards_thread ON cards (thread_id, position);
          CREATE TABLE bots (slug TEXT PRIMARY KEY, position INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE drafts (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, json TEXT NOT NULL);
          CREATE TABLE owner_state (key TEXT PRIMARY KEY, rev INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE runs (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, state TEXT NOT NULL, needs TEXT, reason TEXT, progress TEXT,
            started_at INTEGER NOT NULL, seq INTEGER NOT NULL);
          CREATE INDEX runs_thread ON runs (thread_id, seq);
          CREATE TABLE actions (id TEXT PRIMARY KEY, state TEXT NOT NULL);

          CREATE TABLE outbox (
            n INTEGER PRIMARY KEY AUTOINCREMENT, client_op_id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL,
            kind TEXT NOT NULL, route TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL,
            created_at INTEGER NOT NULL, expires_at INTEGER, last_error TEXT, max_bytes INTEGER, thread_id TEXT, card_id TEXT);
          CREATE TABLE ledger (
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, refs TEXT NOT NULL, proof TEXT NOT NULL, n INTEGER,
            open INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE composer (thread_id TEXT PRIMARY KEY, base_rev INTEGER NOT NULL, dirty INTEGER NOT NULL,
            json TEXT NOT NULL, other TEXT);
          CREATE TABLE link (
            id INTEGER PRIMARY KEY CHECK (id = 1), pairing TEXT, device TEXT, last_seq INTEGER NOT NULL, state_seq INTEGER NOT NULL,
            ledger_n INTEGER NOT NULL, epoch INTEGER NOT NULL, next_expected_at INTEGER, last_contact INTEGER,
            paused INTEGER NOT NULL DEFAULT 0, needs_snapshot INTEGER NOT NULL DEFAULT 1,
            needs_ledger INTEGER NOT NULL DEFAULT 0, inbox TEXT);
          INSERT INTO link (id, last_seq, state_seq, ledger_n, epoch) VALUES (1, 0, 0, 0, 0);
          """)
    }
    migrator.registerMigration("2") { db in
      try db.execute(
        sql: """
          ALTER TABLE composer ADD COLUMN other_rev INTEGER;
          UPDATE composer SET other_rev = base_rev, base_rev = 0 WHERE other IS NOT NULL;
          CREATE TABLE history (thread_id TEXT PRIMARY KEY, first_seq INTEGER NOT NULL);
          """)
    }
    migrator.registerMigration("views") { db in
      try db.execute(
        sql: """
          CREATE TABLE views (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, rev INTEGER NOT NULL, latest INTEGER NOT NULL, json TEXT,
            state TEXT NOT NULL DEFAULT '{}');
          """)
    }
    migrator.registerMigration("house") { db in
      try db.execute(
        sql: "CREATE TABLE house (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)")
    }
    migrator.registerMigration("3") { db in
      // The newest number of a thread is asked for with every change. Without this each message is read for it.
      try db.execute(sql: "CREATE INDEX messages_seq ON messages (thread_id, seq, role)")
    }
    migrator.registerMigration("vault") { db in
      // No value is here. `vault_kept` holds the sealed items that the owner wants without a connection; only the face
      // opens one.
      try db.execute(
        sql: """
          CREATE TABLE vault_items (id TEXT PRIMARY KEY, position INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE vault_kept (id TEXT PRIMARY KEY, version INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE vault_state (
            id INTEGER PRIMARY KEY CHECK (id = 1), is_read INTEGER NOT NULL DEFAULT 0, set_up INTEGER NOT NULL DEFAULT 0,
            opens INTEGER NOT NULL DEFAULT 0, changes INTEGER NOT NULL DEFAULT 0);
          INSERT INTO vault_state (id) VALUES (1);
          """)
    }
    migrator.registerMigration("vault_said") { db in
      // What the list said beside the items: who asks, and what the Mac holds.
      try db.execute(sql: "ALTER TABLE vault_state ADD COLUMN said TEXT")
    }
    migrator.registerMigration("permissions") { db in
      try db.execute(
        sql: """
          CREATE TABLE permissions (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)
          """)
    }
    return migrator
  }
}

func encoded(_ value: some Encodable) throws -> String {
  String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
}

func decoded<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
  try JSONDecoder().decode(type, from: Data(text.utf8))
}

/// The time part of an id orders messages and cards, which come from one clock.
func position(_ id: String) -> String {
  id.split(separator: "_", maxSplits: 1).last.map(String.init) ?? id
}
