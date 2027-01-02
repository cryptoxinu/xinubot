import GRDB
import XinuProtocol

/// What the owner has begun to write on a card and not sent: an answer in their own words, or changes of a draft. It
/// waits here for as long as the card can take it, so that a lock or an end of the app costs no word (L35, rule 11).
extension Store {
  public func halfWritten(on card: CardId) async throws -> JSONObject? {
    try await db.read { db in
      try String.fetchOne(
        db, sql: "SELECT opened(json) FROM half_written WHERE card_id = ?", arguments: [card]
      ).map { try decoded(JSONObject.self, $0) }
    }
  }

  /// Nil: nothing is begun any more. On a card that takes no answer now nothing is kept, whoever was first.
  public func keep(halfWritten words: JSONObject?, on card: CardId) async throws {
    let json = try words.map { try encoded($0) }
    try await db.write { db in
      let thread = try String.fetchOne(
        db, sql: "SELECT thread_id FROM cards WHERE id = ? AND state = 'open'", arguments: [card])
      guard let json, let thread else {
        return try db.execute(
          sql: "DELETE FROM half_written WHERE card_id = ?", arguments: [card])
      }
      try db.execute(
        sql:
          "INSERT OR REPLACE INTO half_written (card_id, thread_id, json) VALUES (?, ?, sealed(?))",
        arguments: [card, thread, json])
    }
  }

  public func hasHalfWritten() async throws -> Bool {
    try await db.read { try Bool.fetchOne($0, sql: "SELECT EXISTS (SELECT 1 FROM half_written)")! }
  }
}
