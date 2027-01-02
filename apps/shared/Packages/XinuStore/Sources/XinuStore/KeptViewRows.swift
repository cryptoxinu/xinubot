import GRDB
import XinuProtocol

/// A trip, and the talk that has it now.
public struct TripOfTalk: Sendable, Equatable {
  public let trip: TripCard
  public let thread: ThreadId
  public let state: CardState

  public init(trip: TripCard, thread: ThreadId, state: CardState) {
    (self.trip, self.thread, self.state) = (trip, thread, state)
  }
}

/// The views that the owner keeps, as the daemon listed them last, so that they stand on Home and under their bot
/// before the first answer and without one. The list is small and always read whole, so it is one row.
extension Store {
  /// The one that was changed last stands first. Nil: this device was never given the list.
  public func observeKeptViews() -> AsyncStream<[KeptView]?> { stream { try Self.keptViews($0) } }

  /// Every trip as its newest card has it, by the talk of that card.
  public func observeTrips() -> AsyncStream<[TripOfTalk]> { stream { try Self.trips($0) } }
  public func trips() async throws -> [TripOfTalk] { try await db.read { try Self.trips($0) } }

  private static func trips(_ db: Database) throws -> [TripOfTalk] {
    let rows = try String.fetchAll(
      db, sql: "SELECT opened(json) FROM cards WHERE kind = 'trip' ORDER BY position, id")
    var trips: [String: TripOfTalk] = [:]
    for row in rows {
      if let card = try? decoded(CardRecord.self, row), case .trip(let trip) = card.body {
        trips[trip.trip] = TripOfTalk(trip: trip, thread: card.threadId, state: card.state)
      }
    }
    return trips.values.sorted { $0.trip.trip < $1.trip.trip }
  }

  public func keptViews() async throws -> [KeptView]? {
    try await db.read { try Self.keptViews($0) }
  }

  /// `asked`: where this device stood when it asked. False: something was heard since then that the list may not know, so
  /// it is not taken and has to be read again.
  @discardableResult
  public func setKeptViews(_ views: [KeptView], asked link: Link) async throws -> Bool {
    try await db.write { db in
      let now = try XinuStore.link(db)
      guard now.acceptsViews(asked: link) else { return false }
      let isLate = try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM events WHERE seq > ? AND type IN ('view.kept', 'view.changed'))
          """, arguments: [link.lastSeq])
      if isLate == true { return false }
      let listed = Set(views.map(\.id))
      let gone = (try Self.keptViews(db) ?? []).filter { !listed.contains($0.id) }
      for view in gone {
        try db.execute(sql: "DELETE FROM views WHERE id = ?", arguments: [view.id])
      }
      // A direct reading since the snapshot has already cleared pending for that copy.
      for view in views {
        try db.execute(
          sql: "UPDATE views SET pending = 0, latest = max(latest, ?) WHERE id = ? AND pending = 1",
          arguments: [view.rev, view.id])
      }
      try db.execute(sql: "DELETE FROM views WHERE pending = 1")
      if db.changesCount > 0 || !gone.isEmpty {
        try db.execute(sql: "UPDATE link SET view_generation = view_generation + 1")
      }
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
