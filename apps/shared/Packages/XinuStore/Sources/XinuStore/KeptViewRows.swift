import GRDB
import XinuProtocol

/// The views that the owner keeps, as the daemon listed them last, so that they stand on Home and under their bot
/// before the first answer and without one. The list is small and always read whole, so it is one row.
extension Store {
  /// The one that was changed last stands first. Nil: this device was never given the list.
  public func observeKeptViews() -> AsyncStream<[KeptView]?> { stream { try Self.keptViews($0) } }

  public func keptViews() async throws -> [KeptView]? {
    try await db.read { try Self.keptViews($0) }
  }

  /// `asked`: where this device stood when it asked. False: something was heard since then that the list may not know, so
  /// it is not taken and has to be read again.
  @discardableResult
  public func setKeptViews(_ views: [KeptView], asked link: Link) async throws -> Bool {
    try await db.write { db in
      let now = try XinuStore.link(db)
      guard (link.epoch, link.ledgerN) == (now.epoch, now.ledgerN) else { return false }
      let isLate = try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM events WHERE seq > ? AND type IN ('view.kept', 'view.changed'))
          """, arguments: [link.lastSeq])
      if isLate == true { return false }
      try Self.put(views, db)
      return true
    }
  }

  private static func keptViews(_ db: Database) throws -> [KeptView]? {
    try String.fetchOne(db, sql: "SELECT opened(json) FROM kept_views").flatMap {
      try? decoded([KeptView].self, $0)
    }
  }

  private static func put(_ views: [KeptView], _ db: Database) throws {
    let sorted = views.sorted { ($0.changedAt, $0.id) > ($1.changedAt, $1.id) }
    try db.execute(
      sql: "INSERT OR REPLACE INTO kept_views (id, json) VALUES (1, sealed(?))",
      arguments: [try encoded(sorted)])
  }

  /// Nothing where the list was never read: the whole of it comes then.
  static func changeKept(_ db: Database, _ change: (inout [KeptView]) -> Void) throws {
    guard let before = try keptViews(db) else { return }
    var after = before
    change(&after)
    if after != before { try put(after, db) }
  }
}
