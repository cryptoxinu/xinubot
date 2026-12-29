import GRDB
import XinuProtocol

/// What the owner has ordered in the open app and the Mac still wants a signature for (R-703).
extension Store {
  /// The open cards of it. Without a lock there is none.
  public func observeOrdered() -> AsyncStream<[CardRecord]> {
    stream { db in
      try rows(
        db,
        """
        SELECT opened(json) FROM cards WHERE state = 'open' AND opened(json) ->> '$.body.ordered' = 1
        ORDER BY id
        """)
    }
  }

  /// True once for each card, whatever became of it: it is written down before anything is signed. So neither a new
  /// connection nor a new start of the app signs a second time, and what the owner put away stays a card.
  public func beginSigning(ordered card: CardId) async throws -> Bool {
    try await db.write { db in
      let isOpen = try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM cards WHERE id = ?1 AND state = 'open')
            AND NOT EXISTS (SELECT 1 FROM outbox WHERE card_id = ?1 AND state != 'kept')
          """, arguments: [card])
      guard isOpen == true else { return false }
      try db.execute(
        sql: "INSERT OR IGNORE INTO ordered_tries (card_id) VALUES (?)", arguments: [card])
      return db.changesCount > 0
    }
  }
}
