import Foundation
import GRDB
import XinuProtocol

/// Where this device stands against the daemon's log.
public struct Link: Sendable, Equatable {
  public var lastSeq = 0
  public var stateSeq = 0
  public var ledgerN = 0
  public var epoch = 0
  /// Only replacing the mirror clears the action history while keeping open cards.
  public let snapshotGeneration: Int
  /// Invalidates copies outside the mirror, even when another workspace consumed the purge.
  public let purgeGeneration: Int
  /// A removal or a snapshot can invalidate a view answer without advancing the ledger.
  let viewGeneration: Int
  public var nextExpectedAt: Millis?
  /// The last time the daemon proved who it is.
  public var lastContact: Millis?
  public var paused = false
  public var needsSnapshot = true
  /// Set after a restore, until the daemon has taken this device's ledger.
  public var needsLedger = false

  init(_ row: Row) {
    lastSeq = row["last_seq"]
    stateSeq = row["state_seq"]
    ledgerN = row["ledger_n"]
    epoch = row["epoch"]
    snapshotGeneration = row["snapshot_generation"]
    purgeGeneration = row["purge_generation"]
    viewGeneration = row["view_generation"]
    nextExpectedAt = row["next_expected_at"]
    lastContact = row["last_contact"]
    paused = row["paused"]
    needsSnapshot = row["needs_snapshot"]
    needsLedger = row["needs_ledger"]
  }

  func acceptsViews(asked before: Link) -> Bool {
    epoch == before.epoch && ledgerN == before.ledgerN && viewGeneration == before.viewGeneration
  }
}

func link(_ db: Database) throws -> Link {
  Link(try Row.fetchOne(db, sql: "SELECT * FROM link")!)
}

extension Store {
  public func link() async throws -> Link { try await db.read { try XinuStore.link($0) } }

  public func noteContact(at time: Millis, nextExpectedAt: Millis?? = .none) async throws {
    try await db.write { db in
      try db.execute(sql: "UPDATE link SET last_contact = ?", arguments: [time])
      if case .some(let next) = nextExpectedAt {
        try db.execute(sql: "UPDATE link SET next_expected_at = ?", arguments: [next])
      }
    }
  }

  /// The mirror is read again from a snapshot before anything else.
  public func askForSnapshot() async throws {
    try await db.write { try $0.execute(sql: "UPDATE link SET needs_snapshot = 1") }
  }

  public func setNeedsLedger(_ needed: Bool) async throws {
    try await db.write {
      try $0.execute(sql: "UPDATE link SET needs_ledger = ?", arguments: [needed])
    }
  }

  // MARK: Ledger

  /// Everything this device knows was removed, with the daemon's proof.
  public func ledger() async throws -> [ClientEntry] {
    try await db.read { db in
      try Row.fetchAll(db, sql: "SELECT * FROM ledger ORDER BY rowid").compactMap(clientEntry)
    }
  }

  /// The entries whose proof the daemon could not check.
  public func openLedger() async throws -> [ClientEntry] {
    try await db.read { db in
      try Row.fetchAll(db, sql: "SELECT * FROM ledger WHERE open ORDER BY rowid")
        .compactMap(clientEntry)
    }
  }

  public func ledgerTaken(_ answer: LedgerAnswer) async throws {
    try await db.write { db in
      try db.execute(sql: "UPDATE ledger SET open = 0")
      for id in answer.open {
        try db.execute(sql: "UPDATE ledger SET open = 1 WHERE id = ?", arguments: [id])
      }
      try db.execute(sql: "UPDATE link SET needs_ledger = 0, needs_snapshot = 1")
    }
  }
}

private func clientEntry(_ row: Row) -> ClientEntry? {
  let fields: JSONObject? = try? [
    "kind": .string(row["kind"]), "id": .string(row["id"]),
    "refs": decoded(JSONValue.self, row["refs"]), "proof": decoded(JSONValue.self, row["proof"]),
  ]
  return try? decoded(ClientEntry.self, encoded(fields))
}

/// The daemon's word takes the place of what was kept before. A live event has no line number, which is 0 here.
func keepEntry(_ entry: ClientEntry, n: Int, _ db: Database) throws {
  try db.execute(
    sql: """
      INSERT INTO ledger (id, kind, refs, proof, n) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, refs = excluded.refs, proof = excluded.proof,
        n = max(n, excluded.n)
      """,
    arguments: [
      entry.id, entry.kind.rawValue, try encoded(entry.refs), try encoded(entry.proof), n,
    ])
}
