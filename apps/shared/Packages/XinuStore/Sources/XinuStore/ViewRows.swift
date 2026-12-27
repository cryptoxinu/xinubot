import Foundation
import GRDB
import XinuProtocol

/// A view as this device read it last, and what the owner chose in its controls.
public struct ViewCopy: Sendable, Equatable {
  public let view: KitView
  /// Which day, tab or weight stands. It never leaves the device by itself.
  public let state: JSONObject

  public init(view: KitView, state: JSONObject = [:]) {
    self.view = view
    self.state = state
  }
}

extension Store {
  public func view(_ id: ViewId) async throws -> ViewCopy? {
    try await db.read { db in
      guard
        let row = try Row.fetchOne(
          db,
          sql: """
            SELECT opened(json) AS json, opened(state) AS state FROM views
            WHERE id = ? AND json IS NOT NULL AND pending = 0
            """,
          arguments: [id])
      else { return nil }
      return ViewCopy(
        view: try decoded(KitView.self, row["json"]),
        state: try decoded(JSONObject.self, row["state"]))
    }
  }

  /// Keeps what was read. An answer that comes late never replaces a newer one. `link`: where this
  /// device stood when it asked. After a restore, or with a newer line of the ledger, the answer may say what is not so
  /// any more, so it is not kept: false.
  @discardableResult
  public func keepView(_ view: KitView, of thread: ThreadId, asked link: Link? = nil) async throws
    -> Bool
  {
    let json = try encoded(view)
    return try await db.write { db in
      let now = try XinuStore.link(db)
      if let link, !now.acceptsViews(asked: link) { return false }
      try db.execute(
        sql: """
          INSERT INTO views (id, thread_id, rev, latest, json, state)
          VALUES (?, ?, ?, ?, sealed(?), sealed('{}'))
          ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, json = excluded.json, pending = 0,
            latest = max(views.latest, excluded.latest) WHERE excluded.rev >= views.rev
          """, arguments: [view.id, thread, view.rev, view.rev, json])
      return true
    }
  }

  public func keepState(_ state: JSONObject, of view: ViewId) async throws {
    let json = try encoded(state)
    try await db.write { db in
      try db.execute(
        sql: "UPDATE views SET state = sealed(?) WHERE id = ?", arguments: [json, view])
    }
  }

  /// The newest revision that this device has heard of, now and at every change. Nil: it keeps none of it, or no more.
  public func observeRevision(of view: ViewId) -> AsyncStream<Int?> {
    stream {
      try Int.fetchOne(
        $0, sql: "SELECT latest FROM views WHERE id = ? AND pending = 0", arguments: [view])
    }
  }

  /// The daemon says that there is a newer one. It is read when somebody looks at it.
  func heard(of view: ViewId, rev: Int, _ db: Database) throws {
    try db.execute(
      sql: "UPDATE views SET latest = max(latest, ?) WHERE id = ?", arguments: [rev, view])
  }
}
