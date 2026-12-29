import CryptoKit
import Foundation
import GRDB
import XinuPlatform
import XinuProtocol

public enum StoreError: Error, Equatable {
  /// An event is missing between the cursor and this one. The client closes its stream and syncs.
  case hole(expected: Int, got: Int)
  /// The database was sealed with another key, or with none. It is never opened under this one.
  case anotherKey
  /// The store was closed, and its key is gone from memory.
  case closed
  /// The database was made for another pairing. It is never opened under this one.
  case anotherPairing
}

/// The database of this device: a mirror of the daemon's log, and four tables that outlive it (`outbox`, `ledger`,
/// `composer`, `link`).
public final class Store: Sendable {
  let db: DatabaseQueue
  let files: Files
  private let seal: Seal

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
    guard [nil, 32].contains(location.key?.count) else { throw StoreError.anotherKey }
    let seal = Seal(location.key.map { SymmetricKey(data: $0) })
    self.seal = seal
    var configuration = Configuration()
    configuration.prepareDatabase { db in
      seal.add(to: db)
      // What a statement sorts has been opened.
      if seal.isOn { try db.execute(sql: "PRAGMA temp_store = MEMORY") }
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
    // A store without a disk keeps nothing on one. What a file on its way needs there ends with the app.
    files = try Files(
      location.folder, location.folder == nil ? Seal(SymmetricKey(size: .bits256)) : seal)
    try migrator.migrate(db)
    try db.write { db in
      try checkSeal(db)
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

  /// The first opening leaves a mark, and every later one has to read it.
  private func checkSeal(_ db: Database) throws {
    let link = try Row.fetchOne(db, sql: "SELECT pairing, mark FROM link")!
    let word = Data("xinu".utf8)
    if seal.isOn, link["pairing"] as String? == nil {
      return try db.execute(sql: "UPDATE link SET mark = ?", arguments: [try seal.close(word)])
    }
    let mark: Data? = link["mark"]
    guard seal.isOn == (mark != nil) else { throw StoreError.anotherKey }
    if let mark, (try? seal.open(mark)) != word { throw StoreError.anotherKey }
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
    files.close()
    defer { seal.forget() }
    try db.close()
  }

  private var migrator: DatabaseMigrator {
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
    migrator.registerMigration("long work") { db in
      try db.execute(
        sql: """
          ALTER TABLE runs ADD COLUMN until_at INTEGER;
          CREATE INDEX events_legs ON events (thread_id, seq) WHERE type = 'run.leg';
          """)
    }
    migrator.registerMigration("3") { db in
      // The newest number of a thread is asked for with every change. Without this each message is read for it.
      try db.execute(sql: "CREATE INDEX messages_seq ON messages (thread_id, seq, role)")
    }
    migrator.registerMigration("whole") { db in
      // The daemon said that nothing of the talk is older than what was read.
      try db.execute(
        sql: "ALTER TABLE history ADD COLUMN is_whole BOOLEAN NOT NULL DEFAULT 0")
    }
    migrator.registerMigration("permissions") { db in
      try db.execute(
        sql: """
          CREATE TABLE permissions (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)
          """)
    }
    migrator.registerMigration("uploads") { db in
      try db.execute(
        sql: "CREATE TABLE uploads (sha256 TEXT PRIMARY KEY, at INTEGER NOT NULL)")
    }
    migrator.registerMigration("originals") { db in
      try db.execute(
        sql: """
          CREATE TABLE originals (sha256 TEXT PRIMARY KEY, copy TEXT, json TEXT NOT NULL);
          CREATE INDEX originals_copy ON originals (copy);
          """)
    }
    migrator.registerMigration("awaited") { db in
      try db.execute(sql: "ALTER TABLE composer ADD COLUMN awaited INTEGER NOT NULL DEFAULT 0")
    }
    // From here on a store can be sealed: a migration reads a text with `opened` and writes it with `sealed`.
    migrator.registerMigration("sealed") { db in
      try db.execute(
        sql: """
          ALTER TABLE link ADD COLUMN mark BLOB;
          ALTER TABLE messages ADD COLUMN run_id TEXT;
          UPDATE messages SET run_id = opened(json) ->> '$.runId';
          """)
    }
    migrator.registerMigration("half_written") { db in
      try db.execute(
        sql: """
          CREATE TABLE half_written (
            card_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, json TEXT NOT NULL);
          """)
    }
    migrator.registerMigration("kept") { db in
      try db.execute(
        sql: """
          CREATE TABLE kept_views (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)
          """)
    }
    migrator.registerMigration("verify views after snapshot") { db in
      // An earlier snapshot may already have missed a removal, even before this upgrade.
      try db.execute(
        sql: """
          ALTER TABLE link ADD COLUMN view_generation INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE views ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
          UPDATE views SET pending = 1;
          DELETE FROM kept_views;
          """)
    }
    // Runs that answer in a talk from a thread of their own, by the talk that they answer in.
    migrator.registerMigration("asides") { db in
      try db.execute(
        sql: """
          CREATE TABLE asides (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, bot TEXT);
          CREATE INDEX asides_thread ON asides (thread_id);
          CREATE INDEX messages_run ON messages (run_id) WHERE run_id IS NOT NULL;
          """)
    }
    // Also repairs stores that already have the table. Keep the cursor, history and any later guest name.
    migrator.registerMigration("index retained asides") { db in
      guard try String.fetchOne(db, sql: "SELECT pairing FROM link") != nil else { return }
      try self.checkSeal(db)
      try db.execute(
        sql: """
          INSERT INTO asides (run_id, thread_id, bot)
          SELECT run_id, thread_id, sealed(opened(json) ->> '$.guest') FROM messages
          WHERE run_id IS NOT NULL AND (opened(json) ->> '$.guest' IS NOT NULL OR opened(json) ->> '$.beside' = 1)
          ON CONFLICT (run_id) DO UPDATE SET bot = coalesce(asides.bot, excluded.bot)
          """)
    }
    migrator.registerMigration("snapshot generation") { db in
      try db.execute(
        sql: "ALTER TABLE link ADD COLUMN snapshot_generation INTEGER NOT NULL DEFAULT 0")
    }
    migrator.registerMigration("lists") { db in
      try db.execute(
        sql: """
          CREATE TABLE lists (
            id INTEGER PRIMARY KEY, name TEXT NOT NULL, at INTEGER NOT NULL, json TEXT NOT NULL)
          """)
    }
    migrator.registerMigration("quick questions") { db in
      try db.execute(
        sql: "CREATE TABLE quick (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)")
    }
    migrator.registerMigration("vault") { db in
      // No value is here. `vault_kept` holds the sealed items that the owner wants without a connection; only the face
      // opens one. `said`: what the list said beside the items, so who asks, and what the Mac holds.
      try db.execute(
        sql: """
          CREATE TABLE vault_items (id TEXT PRIMARY KEY, position INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE vault_kept (id TEXT PRIMARY KEY, version INTEGER NOT NULL, json TEXT NOT NULL);
          CREATE TABLE vault_state (
            id INTEGER PRIMARY KEY CHECK (id = 1), is_read INTEGER NOT NULL DEFAULT 0, set_up INTEGER NOT NULL DEFAULT 0,
            opens INTEGER NOT NULL DEFAULT 0, changes INTEGER NOT NULL DEFAULT 0, said TEXT);
          INSERT INTO vault_state (id) VALUES (1);
          """)
    }
    migrator.registerMigration("thread action events") { db in
      // A page asks for the latest acts even in a talk with no acts and thousands of messages.
      try db.execute(
        sql: """
          CREATE INDEX events_actions ON events (thread_id, seq)
          WHERE type = 'action.state' AND json IS NOT NULL
          """)
    }
    migrator.registerMigration("ordered tries") { db in
      try db.execute(sql: "CREATE TABLE ordered_tries (card_id TEXT PRIMARY KEY)")
    }
    migrator.registerMigration("waiting orders") { db in
      // A proof can be replaced or removed before a message leaves. Its lifetime is not the order's.
      try db.execute(sql: "ALTER TABLE outbox ADD COLUMN keeps_order INTEGER NOT NULL DEFAULT 0")
      try db.execute(
        sql: """
          UPDATE outbox SET keeps_order = 1 WHERE kind = 'message' AND state IN ('queued', 'sending', 'held')
            AND (last_error = ? OR json_extract(opened(body), '$.session.id') IS NOT NULL)
          """, arguments: [ErrorCode.needsApproval.rawValue])
    }
    migrator.registerMigration("purge generation") { db in
      try db.execute(
        sql: "ALTER TABLE link ADD COLUMN purge_generation INTEGER NOT NULL DEFAULT 0")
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
