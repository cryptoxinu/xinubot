import Foundation
import GRDB
import XinuProtocol

/// The work a bot is doing in a thread, or did last.
public struct RunStatus: Sendable, Equatable {
  public let id: RunId
  public let state: RunState
  public let needs: Needs?
  public let reason: String?
  public let progress: String?
  public let startedAt: Millis

  init(_ row: Row) {
    id = row["id"]
    state = RunState(rawValue: row["state"])
    needs = (row["needs"] as String?).map(Needs.init(rawValue:))
    reason = row["reason"]
    progress = row["progress"]
    startedAt = row["started_at"]
  }

  public var isActive: Bool { state == .queued || state == .running || state == .needsOwner }
}

/// One thread as the roster shows it.
public struct ThreadSummary: Sendable, Equatable, Identifiable {
  public let thread: ThreadRecord
  public let last: MessageRecord?
  public let run: RunStatus?
  public let unread: Bool
  /// Open cards that need an answer.
  public let waiting: Int
  public var id: ThreadId { thread.id }
}

public struct RosterContent: Sendable, Equatable {
  public var bots: [BotRecord] = []
  public var threads: [ThreadSummary] = []
  public var roster = Roster(sections: [], pinned: [], hidden: [])
  public var rosterRev = 0
  /// Open cards that need an answer, the oldest first.
  public var waiting: [CardRecord] = []
  /// Cards of the same kinds that were answered or ran out, the newest first.
  public var earlier: [CardRecord] = []

  public init() {}
}

public struct ThreadContent: Sendable, Equatable {
  public var thread: ThreadRecord?
  public var messages: [MessageRecord] = []
  public var cards: [CardRecord] = []
  public var drafts: [DraftChanged] = []
  public var actions: [ActionId: ActionState] = [:]
  public var outbox: [OutboxItem] = []
  public var run: RunStatus?
  /// The last event of this thread, which a read mark names.
  public var lastSeq: Int?
  /// There is more in the mirror than was asked for.
  public var more = false

  public init() {}
}

extension Store {
  public func observeLink() -> AsyncStream<Link> { stream { try XinuStore.link($0) } }

  public func observeOutbox() -> AsyncStream<[OutboxItem]> { stream { try XinuStore.outbox($0) } }

  public func observeInbox() -> AsyncStream<InboxChanged?> {
    stream { db in
      try String.fetchOne(db, sql: "SELECT inbox FROM link").map {
        try decoded(InboxChanged.self, $0)
      }
    }
  }

  public func observeComposer(_ thread: ThreadId) -> AsyncStream<ComposerText> {
    stream { db in
      try Row.fetchOne(db, sql: "SELECT * FROM composer WHERE thread_id = ?", arguments: [thread])
        .map { row in
          ComposerText(
            text: try decoded(UnsentText.self, row["json"]), baseRev: row["base_rev"],
            dirty: row["dirty"],
            other: try (row["other"] as String?).map { try decoded(UnsentText.self, $0) })
        } ?? .empty
    }
  }

  public func observeRoster() -> AsyncStream<RosterContent> {
    stream { db in
      var content = RosterContent()
      content.bots = try rows(db, "SELECT json FROM bots ORDER BY position")
      if let entry = try XinuStore.state(db, "roster") {
        content.rosterRev = entry.rev
        content.roster =
          (try? decoded(Roster.self, encoded(entry.value))) ?? content.roster
      }
      let threads: [ThreadRecord] = try rows(db, "SELECT json FROM threads")
      content.threads = try threads.filter { $0.archivedAt == nil }
        .map { try summary($0, db) }
        .sorted { order($0) > order($1) }
      // An archived thread asks for nothing.
      let shown = Set(content.threads.map(\.id))
      content.waiting = try rows(
        db, "SELECT json FROM cards WHERE state = 'open' AND kind IN (\(needsOwner)) ORDER BY id"
      )
      .filter { (card: CardRecord) in shown.contains(card.threadId) }
      content.earlier = try rows(
        db,
        """
        SELECT json FROM cards WHERE state IN ('resolved', 'expired', 'dismissed')
        AND kind IN (\(needsOwner)) ORDER BY id DESC LIMIT 20
        """
      ).filter { (card: CardRecord) in shown.contains(card.threadId) }
      return content
    }
  }

  public func observeThread(_ id: ThreadId, limit: Int) -> AsyncStream<ThreadContent> {
    stream { try content(id, limit: limit, $0) }
  }

  public func thread(_ id: ThreadId, limit: Int = 200) async throws -> ThreadContent {
    try await db.read { try content(id, limit: limit, $0) }
  }

  public func card(_ id: CardId) async throws -> CardRecord? {
    try await db.read { db in
      try rows(db, "SELECT json FROM cards WHERE id = ?", [id]).first
    }
  }

  /// The oldest event of a thread that this device has.
  public func firstSeq(of thread: ThreadId) async throws -> Int? {
    try await db.read { db in
      try Int.fetchOne(
        db, sql: "SELECT min(seq) FROM events WHERE thread_id = ?", arguments: [thread])
    }
  }

  /// Ids whose event number a snapshot did not give.
  public func threadsWithoutSeq(limit: Int) async throws -> [ThreadId] {
    try await db.read { db in
      try String.fetchAll(
        db,
        sql: """
          SELECT thread_id FROM messages GROUP BY thread_id HAVING max(seq) IS NULL
          ORDER BY max(position) DESC LIMIT ?
          """, arguments: [limit])
    }
  }

  /// Every text cell of every table, for the test that looks for a purged word.
  func everyText() async throws -> String {
    try await db.read { db in
      let tables = try String.fetchAll(
        db, sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
      return try tables.flatMap { try Row.fetchAll(db, sql: "SELECT * FROM \($0)") }
        .map { "\($0)" }.joined(separator: "\n")
    }
  }

  /// Ends quietly when the store closes, as it does when the phone locks.
  private func stream<T: Sendable & Equatable>(
    _ fetch: @escaping @Sendable (Database) throws -> T
  ) -> AsyncStream<T> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: T.self, bufferingPolicy: .bufferingNewest(1))
    let observation = ValueObservation.tracking(fetch).removeDuplicates()
    let task = Task { [db] in
      do {
        for try await value in observation.values(in: db) { continuation.yield(value) }
      } catch {}
      continuation.finish()
    }
    continuation.onTermination = { _ in task.cancel() }
    return stream
  }
}

private func content(_ id: ThreadId, limit: Int, _ db: Database) throws -> ThreadContent {
  var content = ThreadContent()
  content.thread = try rows(db, "SELECT json FROM threads WHERE id = ?", [id]).first
  let messages: [MessageRecord] = try rows(
    db, "SELECT json FROM messages WHERE thread_id = ? ORDER BY position DESC LIMIT ?",
    [id, limit + 1])
  content.more = messages.count > limit
  content.messages = messages.prefix(limit).reversed()
  let from = content.more ? content.messages.first.map { position($0.id) } ?? "" : ""
  content.cards = try rows(
    db, "SELECT json FROM cards WHERE thread_id = ? AND position >= ? ORDER BY position",
    [id, from])
  content.drafts = try rows(
    db, "SELECT json FROM drafts WHERE card_id IN (SELECT id FROM cards WHERE thread_id = ?)",
    [id])
  for row in try Row.fetchAll(db, sql: "SELECT id, state FROM actions") {
    content.actions[row["id"]] = ActionState(rawValue: row["state"])
  }
  content.outbox = try XinuStore.outbox(db, where: "thread_id = ?", [id])
  content.run = try run(id, db)
  content.lastSeq = try lastSeq(id, db)
  return content
}

/// The kinds of cards that wait for the owner. Everything that counts them counts these.
private let needsOwner = "'approval', 'question', 'draft', 'challenge', 'sign_in', 'grant_renewal'"

private func summary(_ thread: ThreadRecord, _ db: Database) throws -> ThreadSummary {
  let last: MessageRecord? = try rows(
    db, "SELECT json FROM messages WHERE thread_id = ? ORDER BY position DESC LIMIT 1",
    [thread.id]
  ).first
  let mark = try XinuStore.state(db, "read:\(thread.id)").flatMap {
    try? decoded(ReadMark.self, encoded($0.value)).seq
  }
  let newest = try Int.fetchOne(
    db, sql: "SELECT max(seq) FROM messages WHERE thread_id = ? AND role != 'owner'",
    arguments: [thread.id])
  let waiting = try Int.fetchOne(
    db,
    sql: """
      SELECT count(*) FROM cards WHERE thread_id = ? AND state = 'open'
        AND kind IN (\(needsOwner))
      """, arguments: [thread.id])
  return ThreadSummary(
    thread: thread, last: last, run: try run(thread.id, db),
    unread: (newest ?? 0) > (mark ?? 0), waiting: waiting ?? 0)
}

private func run(_ thread: ThreadId, _ db: Database) throws -> RunStatus? {
  try Row.fetchOne(
    db,
    sql: """
      SELECT * FROM runs WHERE thread_id = ?
      ORDER BY state IN ('running', 'needs_owner', 'queued') DESC, seq DESC LIMIT 1
      """, arguments: [thread]
  ).map(RunStatus.init)
}

private func lastSeq(_ thread: ThreadId, _ db: Database) throws -> Int? {
  try Int.fetchOne(
    db,
    sql: """
      SELECT max(s) FROM (SELECT max(seq) s FROM messages WHERE thread_id = ?1
        UNION ALL SELECT max(seq) FROM cards WHERE thread_id = ?1)
      """, arguments: [thread])
}

private func order(_ summary: ThreadSummary) -> String {
  position(summary.last?.id ?? summary.thread.id)
}

private func rows<T: Decodable>(
  _ db: Database, _ sql: String, _ arguments: StatementArguments = []
) throws -> [T] {
  try String.fetchAll(db, sql: sql, arguments: arguments).map { try decoded(T.self, $0) }
}
