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
  /// The vault is set up and nothing opens it any more: no device, and no recovery key.
  public var isClosed = false
  /// This device holds that key, sealed for its own.
  public var opens = false
  /// What the Mac holds of the owner's key, and whether the recovery key opens the vault too.
  public var host: VaultItemsAnswer.Host?
  public var paper: VaultItemsAnswer.Paper?
  /// The devices that want to be let in.
  public var asks: [DeviceId] = []
  /// What was on "Always" and waits for the owner to turn it on again.
  public var wereAlways: [ItemId] = []
  /// Those of them that have a new value since. The others were on it before a restore.
  public var renewed: Set<ItemId> = []
  /// Those whose approval ended with the device that gave it.
  public var deviceGone: Set<ItemId> = []
  /// So many more can be seen only on another device of the owner.
  public var elsewhere = 0
  /// What no device can see any more, until the owner shows it.
  public var unseen: VaultUnseen?
  /// The same of what only a device left that was never the owner's.
  public var notYours: VaultUnseen?
  /// Goes up with each event about an item or about who opens the vault, so that the list is read again.
  public var changes = 0

  public init() {}
}

extension Store {
  public func observeVault() -> AsyncStream<VaultContent> { stream { try vaultContent($0) } }
  public func vault() async throws -> VaultContent { try await db.read { try vaultContent($0) } }

  /// The whole list. The sealed form of an older version, or of an item that is gone, goes with it.
  public func replaceVault(_ answer: VaultItemsAnswer) async throws {
    try await db.write { db in
      try db.execute(sql: "DELETE FROM vault_items")
      for (index, item) in answer.items.enumerated() {
        try db.execute(
          sql: "INSERT OR REPLACE INTO vault_items (id, position, json) VALUES (?, ?, sealed(?))",
          arguments: [item.id, index, try encoded(item)])
      }
      try db.execute(
        sql: "UPDATE vault_state SET is_read = 1, set_up = ?, opens = ?, said = sealed(?)",
        arguments: [answer.setUp, answer.opens, try encoded(answer.withoutItems)])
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
        sql: "UPDATE vault_items SET json = sealed(?) WHERE id = ?",
        arguments: [try encoded(item), item.id])
    }
  }

  public func forgetVaultItem(_ item: ItemId) async throws {
    try await db.write { try dropFromVault(item, $0) }
  }

  // MARK: Without a connection

  /// Keeps the sealed form of an item here. It opens only with the vault key of this device. False: the item was removed
  /// while this was under way, or this device opens the vault no more. `ifStillKept`: only in the place of an older one,
  /// which the owner may have given up meanwhile.
  @discardableResult
  public func keepOffline(
    _ sealed: VaultEnvelopeAnswer, ifStillKept: Bool = false
  ) async throws -> Bool {
    let id = sealed.envelope.item
    return try await db.write { db in
      let mayStay = try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM vault_items WHERE id = ?)
            AND EXISTS (SELECT 1 FROM vault_state WHERE opens = 1)
            AND (? OR EXISTS (SELECT 1 FROM vault_kept WHERE id = ?))
          """, arguments: [id, !ifStillKept, id])
      guard mayStay == true else { return false }
      try db.execute(
        sql: "INSERT OR REPLACE INTO vault_kept (id, version, json) VALUES (?, ?, sealed(?))",
        arguments: [id, sealed.envelope.version, try encoded(sealed)])
      return true
    }
  }
  public func kept(_ item: ItemId) async throws -> VaultEnvelopeAnswer? {
    try await db.read {
      try rows($0, "SELECT opened(json) FROM vault_kept WHERE id = ?", [item]).first
    }
  }
  /// Those of which the daemon has a newer version by now.
  public func outdated() async throws -> [ItemId] {
    try await db.read {
      try String.fetchAll(
        $0,
        sql: """
          SELECT k.id FROM vault_kept k JOIN vault_items i ON i.id = k.id
          WHERE json_extract(opened(i.json), '$.version') != k.version
          """)
    }
  }
  public func dropKept(_ item: ItemId) async throws {
    try await db.write {
      try $0.execute(sql: "DELETE FROM vault_kept WHERE id = ?", arguments: [item])
    }
  }
}

extension VaultItemsAnswer {
  fileprivate var withoutItems: VaultItemsAnswer {
    var answer = self
    answer.items = []
    return answer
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
  try db.execute(
    sql: "UPDATE vault_state SET is_read = 0, set_up = 0, opens = 0, changes = 0, said = NULL")
}

private func vaultContent(_ db: Database) throws -> VaultContent {
  var content = VaultContent()
  content.items = try rows(db, "SELECT opened(json) FROM vault_items ORDER BY position")
  content.kept = Set(try String.fetchAll(db, sql: "SELECT id FROM vault_kept"))
  let state = "SELECT is_read, set_up, opens, changes, opened(said) AS said FROM vault_state"
  if let row = try Row.fetchOne(db, sql: state) {
    content.isRead = row["is_read"]
    content.isSetUp = row["set_up"]
    content.opens = row["opens"]
    content.changes = row["changes"]
    if let said: String = row["said"] {
      let answer = try decoded(VaultItemsAnswer.self, said)
      (content.host, content.paper) = (answer.host, answer.paper)
      (content.asks, content.wereAlways) = (answer.asks ?? [], answer.wereAlways ?? [])
      (content.isClosed, content.renewed) = (answer.closed == true, Set(answer.renewed ?? []))
      content.deviceGone = Set(answer.deviceGone ?? [])
      (content.elsewhere, content.unseen) = (answer.elsewhere ?? 0, answer.unseen)
      content.notYours = answer.notYours
    }
  }
  return content
}
