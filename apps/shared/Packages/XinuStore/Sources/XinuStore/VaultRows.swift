import Foundation
import GRDB
import XinuProtocol

/// The vault as this device may show it without a connection: titles, kinds, places, hints and choices. No value.
public struct VaultContent: Sendable, Equatable {
  public var items: [VaultItem] = []
  /// The items whose sealed form is on this device.
  public var kept: Set<ItemId> = []
  /// The list came from the daemon once. Before that an empty one says nothing.
  public var isRead = false
  /// The owner's key exists.
  public var isSetUp = false
  /// This device holds that key, sealed for its own.
  public var opens = false
  /// Goes up with each event that names an item, so that the list is read again.
  public var changes = 0

  public init() {}
}

extension Store {
  public func observeVault() -> AsyncStream<VaultContent> { stream { try vault($0) } }
  public func vault() async throws -> VaultContent { try await db.read { try vault($0) } }

  private func vault(_ db: Database) throws -> VaultContent {
    var content = VaultContent()
    content.items = try rows(db, "SELECT json FROM vault_items ORDER BY position")
    content.kept = Set(try String.fetchAll(db, sql: "SELECT id FROM vault_kept"))
    if let row = try Row.fetchOne(db, sql: "SELECT * FROM vault_state") {
      content.isRead = row["is_read"]
      content.isSetUp = row["set_up"]
      content.opens = row["opens"]
      content.changes = row["changes"]
    }
    return content
  }

  /// The whole list. The sealed form of an older version, or of an item that is gone, goes with it.
  public func replaceVault(_ answer: VaultItemsAnswer) async throws {
    try await db.write { db in
      try db.execute(sql: "DELETE FROM vault_items")
      for (index, item) in answer.items.enumerated() {
        try db.execute(
          sql: "INSERT OR REPLACE INTO vault_items (id, position, json) VALUES (?, ?, ?)",
          arguments: [item.id, index, try encoded(item)])
      }
      try db.execute(
        sql: "UPDATE vault_state SET is_read = 1, set_up = ?, opens = ?",
        arguments: [answer.setUp, answer.opens])
      if answer.opens {
        try db.execute(sql: "DELETE FROM vault_kept WHERE id NOT IN (SELECT id FROM vault_items)")
      } else {
        try db.execute(sql: "DELETE FROM vault_kept")
      }
    }
  }

  /// The present state of one item, after a change of it.
  public func put(_ item: VaultItem) async throws {
    try await db.write { db in
      try db.execute(
        sql: "UPDATE vault_items SET json = ? WHERE id = ?",
        arguments: [try encoded(item), item.id])
    }
  }

  public func forgetVaultItem(_ item: ItemId) async throws {
    try await db.write { try dropFromVault(item, $0) }
  }

  // MARK: Without a connection

  /// Keeps the sealed form of an item here. It opens only with the vault key of this device.
  public func keepOffline(_ sealed: VaultEnvelopeAnswer) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO vault_kept (id, version, json) VALUES (?, ?, ?)",
        arguments: [sealed.envelope.item, sealed.envelope.version, try encoded(sealed)])
    }
  }
  public func kept(_ item: ItemId) async throws -> VaultEnvelopeAnswer? {
    try await db.read { try rows($0, "SELECT json FROM vault_kept WHERE id = ?", [item]).first }
  }
  /// Those of which the daemon has a newer version by now.
  public func outdated() async throws -> [ItemId] {
    try await db.read {
      try String.fetchAll(
        $0,
        sql: """
          SELECT k.id FROM vault_kept k JOIN vault_items i ON i.id = k.id
          WHERE json_extract(i.json, '$.version') != k.version
          """)
    }
  }
  public func dropKept(_ item: ItemId) async throws {
    try await db.write {
      try $0.execute(sql: "DELETE FROM vault_kept WHERE id = ?", arguments: [item])
    }
  }
}

func vaultChanged(_ db: Database) throws {
  try db.execute(sql: "UPDATE vault_state SET changes = changes + 1")
}

func dropFromVault(_ item: String, _ db: Database) throws {
  for table in ["vault_items", "vault_kept"] {
    try db.execute(sql: "DELETE FROM \(table) WHERE id = ?", arguments: [item])
  }
}

func dropVault(_ db: Database) throws {
  for table in ["vault_items", "vault_kept"] { try db.execute(sql: "DELETE FROM \(table)") }
  try db.execute(sql: "UPDATE vault_state SET is_read = 0, set_up = 0, opens = 0, changes = 0")
}
