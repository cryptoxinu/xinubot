import Foundation
import GRDB
import SQLite3
import Synchronization
import XinuProtocol

/// The work a bot is doing in a thread, or did last.
public struct RunStatus: Sendable, Equatable {
  public let id: RunId
  public let state: RunState
  public let needs: Needs?
  public let reason: String?
  public let progress: String?
  /// When it goes on by itself, of a wait that ends so.
  public let until: Millis?
  public let startedAt: Millis

  init(_ row: Row) {
    id = row["id"]
    state = RunState(rawValue: row["state"])
    needs = (row["needs"] as String?).map(Needs.init(rawValue:))
    reason = row["reason"]
    progress = row["progress"]
    until = row["until_at"]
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
  /// Its bot was asked something in another talk and answers there. This thread holds only its work for that.
  public var isAside = false
  public var id: ThreadId { thread.id }
}

/// What answers in a talk beside the work of its bot: a bot that was called with @name, or the bot of the talk itself.
public struct AsideRun: Sendable, Equatable, Identifiable {
  public let run: RunStatus
  /// Nil for the bot of the talk.
  public let guest: Slug?
  public var id: RunId { run.id }
}

public struct RosterContent: Sendable, Equatable {
  public var bots: [BotRecord] = []
  public var threads: [ThreadSummary] = []
  /// Those that the owner put away, the latest talk first. They ask for nothing.
  public var away: [ThreadSummary] = []
  public var roster = Roster(sections: [], pinned: [], hidden: [])
  public var rosterRev = 0
  /// Open cards that need an answer, the oldest first.
  public var waiting: [CardRecord] = []
  /// Open approvals whose own run is still waiting for approval, even if the talk shows another run.
  public var pendingApprovals: Set<CardId> = []
  /// Cards of the same kinds that were answered or ran out, the newest first.
  public var earlier: [CardRecord] = []
  /// Those that nobody answered in time, the newest first. One that is asked again leaves them.
  public var ranOut: [CardRecord] = []
  /// The mirror was read from the daemon. Before that an empty list says nothing.
  public var isRead = false

  public init() {}
}

public struct ThreadContent: Sendable, Equatable {
  /// The thread is here, or the snapshot has arrived and its absence means it is gone.
  public fileprivate(set) var isKnown = false
  public var thread: ThreadRecord?
  public var messages: [MessageRecord] = []
  /// Of a thread that goes on from another one: what was said there up to that point, oldest first. It is there when
  /// all of the thread's own messages are, and it holds what was said in the threads before that one too.
  public var earlier: [MessageRecord] = []
  public var cards: [CardRecord] = []
  public var drafts: [DraftChanged] = []
  public var actions: [ActionId: ActionState] = [:]
  public var outbox: [OutboxItem] = []
  public var run: RunStatus?
  /// What is at work on an answer in this talk from a thread of its own, the first to begin first.
  public var asides: [AsideRun] = []
  /// The events of the types that were asked for, oldest first. Each says something about one message.
  public var notes: [EventFrame] = []
  /// A `run.leg` for each part of long work that is over, oldest first.
  public var legs: [EventFrame] = []
  /// Acts that are done and that a message of the owner had ordered, oldest first.
  public var orders: [OwnersOrder] = []
  /// The last event of this thread, which a read mark names.
  public var lastSeq: Int?
  /// There is more in the mirror than was asked for.
  public var more = false
  /// The thread whose older events only the daemon has: this one, or one that it goes on from. Nil when all is here.
  public var older: ThreadId?

  public init() {}

  /// All that is shown, oldest first.
  public var all: [MessageRecord] { earlier + messages }
}

/// An act that went out by the owner's own order, with what says so.
public struct OwnersOrder: Sendable, Equatable {
  public let action: ActionId
  /// When it was done.
  public let at: Millis
  public let text: String
  /// Nil when it is not on this device, or not any more.
  public let message: MessageRecord?
  /// Messages from that one to the end, zero when gone. Beyond the page and its lookahead,
  /// nil until the caller asks the store on a tap.
  public let back: Int?

  public init(action: ActionId, at: Millis, text: String, message: MessageRecord?, back: Int?) {
    (self.action, self.at, self.text, self.message, self.back) = (action, at, text, message, back)
  }
}

/// Prepare can return before sync catches up. A later card may no longer name its proposal.
public struct SigningCard: Sendable, Equatable {
  public let card: CardRecord?
  public let superseded: Bool
  /// Read with the card so even a byte-identical replacement reaches a waiting sheet.
  public let snapshotGeneration: Int?
}

extension Store {
  public func observeLink() -> AsyncStream<Link> { stream { try XinuStore.link($0) } }

  public func observeOutbox() -> AsyncStream<[OutboxItem]> { stream { try XinuStore.outbox($0) } }

  /// The newest of these in the outbox, and nil when there is none, for then it has been taken.
  public func observeWaiting(_ mutation: Mutation) -> AsyncStream<OutboxItem?> {
    stream {
      try XinuStore.outbox($0, where: "opened(route) = ?", [mutation.route]).last {
        $0.isOne(of: mutation)
      }
    }
  }

  /// The devices that a card asks about, with what became of that card.
  public func observeAskedDevices() -> AsyncStream<[DeviceId: CardState]> {
    stream { db in
      let rows: [CardRecord] = try rows(
        db,
        """
        SELECT opened(json) FROM cards WHERE kind = 'notice' AND instr(opened(json), 'shownTo')
        ORDER BY id
        """)
      return rows.reduce(into: [:]) { all, card in
        if case .notice(let notice) = card.body, let device = notice.device {
          all[device.id] = card.state
        }
      }
    }
  }

  public func observeInbox() -> AsyncStream<InboxChanged?> {
    stream { db in
      try String.fetchOne(db, sql: "SELECT opened(inbox) FROM link").map {
        try decoded(InboxChanged.self, $0)
      }
    }
  }

  public func observeComposer(_ thread: ThreadId) -> AsyncStream<ComposerText> {
    stream { db in
      try XinuStore.composer(thread, db)
    }
  }

  public func observeRoster() -> AsyncStream<RosterContent> {
    stream { db in
      var content = RosterContent()
      // Only this column: the row also has the time of the last ping, and the list would be made anew with each.
      content.isRead = try Bool.fetchOne(db, sql: "SELECT needs_snapshot FROM link") == false
      content.bots = try rows(db, "SELECT opened(json) FROM bots ORDER BY position")
      if let entry = try XinuStore.state(db, "roster") {
        content.rosterRev = entry.rev
        content.roster =
          (try? decoded(Roster.self, encoded(entry.value))) ?? content.roster
      }
      let threads: [ThreadRecord] = try rows(db, "SELECT opened(json) FROM threads")
      // A run that is over is not among what a new device is given, but the words that began it are. There are few asides
      // and many messages, and SQLite does not know that: CROSS JOIN makes it begin with the asides (each by its index).
      let asides = try Set(
        ThreadId.fetchAll(
          db,
          sql: """
            SELECT r.thread_id FROM asides a CROSS JOIN runs r ON r.id = a.run_id
            WHERE r.thread_id != a.thread_id
            UNION
            SELECT m.thread_id FROM asides a CROSS JOIN messages m ON m.run_id = a.run_id
            WHERE m.thread_id != a.thread_id
            """))
      let all = try threads.map { thread in
        var one = try summary(thread, db)
        one.isAside = asides.contains(thread.id)
        return one
      }
      .sorted { order($0) > order($1) }
      content.threads = all.filter { $0.thread.archivedAt == nil }
      content.away = all.filter { $0.thread.archivedAt != nil }
      // An archived thread asks for nothing.
      let shown = Set(content.threads.map(\.id))
      content.waiting = try rows(
        db, "SELECT opened(json) FROM cards WHERE state = 'open' AND \(waits) ORDER BY id"
      )
      .filter { (card: CardRecord) in shown.contains(card.threadId) }
      for card in content.waiting {
        guard case .approval(let approval) = card.body, let run = card.runId else { continue }
        // Snapshots include open cards but no action history. A later decision can precede the card update.
        let pending = try Bool.fetchOne(
          db,
          sql: """
            SELECT EXISTS (SELECT 1 FROM runs WHERE id = ? AND thread_id = ?
              AND state = 'needs_owner' AND needs = 'approval')
              AND NOT EXISTS (SELECT 1 FROM actions WHERE id = ? AND state != 'proposed')
            """, arguments: [run, card.threadId, approval.actionId])
        if pending == true { content.pendingApprovals.insert(card.id) }
      }
      content.earlier = try rows(
        db,
        """
        SELECT opened(json) FROM cards WHERE state IN ('resolved', 'dismissed')
        AND \(asked) ORDER BY id DESC LIMIT 20
        """
      ).filter { (card: CardRecord) in shown.contains(card.threadId) }
      content.ranOut = try rows(
        db,
        """
        SELECT opened(json) FROM cards WHERE state IN ('expired', 'lost')
        AND \(asked) ORDER BY id DESC LIMIT 20
        """
      ).filter { (card: CardRecord) in shown.contains(card.threadId) }
      return content
    }
  }

  /// The newest messages of a thread. A cache that goes from one page to the next keeps a long thread from being
  /// decoded again with every change. With a `start`, new messages make the page longer and take none away at its
  /// beginning, also when the talk was not looked at for a while.
  public func observeThread(
    _ id: ThreadId, limit: Int, card: CardId? = nil, notes: Set<String> = [],
    cache: ThreadCache = ThreadCache(), from start: PageStart? = nil
  ) -> AsyncStream<ThreadContent> {
    stream {
      let limit = max(limit, try start?.reach(in: id, $0) ?? 0)
      let page = try content(id, limit: limit, card: card, notes: notes, $0, cache)
      start?.keep(page.all.first)
      return page
    }
  }

  /// Nil when the card is gone.
  public func observeCard(_ id: CardId) -> AsyncStream<CardRecord?> {
    stream { try readCard(id, $0) }
  }

  /// The card of one call, by the name that the call has everywhere else. Nil: it is not here.
  public func observeCall(_ id: ActionId) -> AsyncStream<CardRecord?> {
    stream { db in
      let found: [CardRecord] = try rows(
        db,
        """
        SELECT opened(json) FROM cards
        WHERE kind = 'call' AND opened(json) ->> '$.body.callId' = ?
        """, [id])
      return found.first
    }
  }

  /// Read together so coalescing card updates cannot hide a withdrawn proposal.
  public func observeSigningCard(_ id: CardId, proposal: ActionId?) -> AsyncStream<SigningCard> {
    stream { try readSigningCard(id, proposal, $0) }
  }

  public func signingCard(_ id: CardId, proposal: ActionId?) async throws -> SigningCard {
    try await db.read { try readSigningCard(id, proposal, $0) }
  }

  /// Whether a run is still at work and this action of it has not left for the world.
  public func observeStop(of action: ActionId, run: RunId) -> AsyncStream<Bool> {
    stream { db in
      try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM runs WHERE id = ? AND state IN ('queued', 'running', 'needs_owner'))
            AND NOT EXISTS (SELECT 1 FROM actions WHERE id = ? AND state NOT IN ('proposed', 'approved'))
          """, arguments: [run, action]) ?? false
    }
  }

  /// Those of these runs that are over. One that this device does not know is not among them.
  public func overRuns(among ids: Set<RunId>) async throws -> Set<RunId> {
    try await db.read { db in
      try Set(
        RunId.fetchAll(
          db,
          sql: """
            SELECT id FROM runs WHERE id IN (SELECT value FROM json_each(?))
              AND state NOT IN ('queued', 'running', 'needs_owner')
            """, arguments: [encoded(ids.sorted())]))
    }
  }

  public func thread(_ id: ThreadId, limit: Int = 200) async throws -> ThreadContent {
    try await db.read { try content(id, limit: limit, $0) }
  }

  /// Only a jump to an older order needs to count past the page. A message removed since
  /// the tap or belonging to another thread gives zero.
  public func messagesBack(to message: MessageId, in thread: ThreadId) async throws -> Int {
    try await db.read { db in
      try Int.fetchOne(
        db,
        sql: """
          SELECT count(*) FROM messages WHERE thread_id = ?1 AND position >= (
            SELECT position FROM messages WHERE id = ?2 AND thread_id = ?1)
          """, arguments: [thread, message]) ?? 0
    }
  }

  public func card(_ id: CardId) async throws -> CardRecord? {
    try await db.read { try readCard(id, $0) }
  }

  /// What this device has of some tasks and acts: the bot of each task, and the card that asked for each act.
  public func doing(runs: [RunId], actions: [ActionId]) async throws
    -> (bots: [RunId: Slug], cards: [ActionId: CardRecord])
  {
    try await db.read { db in
      var bots: [RunId: Slug] = [:]
      for row in try Row.fetchAll(
        db,
        sql: """
          SELECT runs.id, opened(threads.json) ->> '$.bot' AS bot
          FROM runs JOIN threads ON threads.id = runs.thread_id
          WHERE runs.id IN (SELECT value FROM json_each(?))
          """, arguments: [try encoded(runs)])
      {
        bots[row["id"]] = row["bot"] as String?
      }
      let asked: [CardRecord] = try rows(
        db,
        """
        SELECT opened(json) FROM cards WHERE kind IN ('approval', 'draft')
        AND opened(json) ->> '$.body.actionId' IN (SELECT value FROM json_each(?)) ORDER BY id
        """, [try encoded(actions)])
      var cards: [ActionId: CardRecord] = [:]
      for card in asked { if let id = actionId(card) { cards[id] = card } }
      return (bots, cards)
    }
  }

  /// The oldest event of a thread that this device has read. History goes on from there.
  public func firstSeq(of thread: ThreadId) async throws -> Int? {
    try await db.read { db in
      try Int.fetchOne(
        db,
        sql: """
          SELECT min(s) FROM (SELECT min(seq) s FROM events WHERE thread_id = ?1
            UNION ALL SELECT first_seq FROM history WHERE thread_id = ?1)
          """, arguments: [thread])
    }
  }

  /// Ids whose event number a snapshot did not give.
  public func threadsWithoutSeq(
    limit: Int, except known: Set<ThreadId> = []
  ) async throws -> [ThreadId] {
    try await db.read { db in
      try String.fetchAll(
        db,
        sql: """
          SELECT thread_id FROM messages WHERE thread_id NOT IN (SELECT value FROM json_each(?))
          GROUP BY thread_id HAVING max(seq) IS NULL ORDER BY max(position) DESC LIMIT ?
          """, arguments: [try encoded(known), limit])
    }
  }

  /// The talks that these messages and runs belong to. `isWhole` is false when one of them is not here, so that nobody
  /// knows which talk it is.
  public func talks(of refs: [String]) async throws -> (found: [ThreadId], isWhole: Bool) {
    let ids = refs.filter { $0.hasPrefix("msg_") || $0.hasPrefix("run_") }
    guard !ids.isEmpty else { return ([], true) }
    return try await db.read { db in
      let known = try Row.fetchAll(
        db,
        sql: """
          WITH ids AS (SELECT value FROM json_each(?))
          SELECT id AS ref, thread_id FROM messages WHERE id IN ids
          UNION SELECT run_id, thread_id FROM messages WHERE run_id IN ids
          UNION SELECT id, thread_id FROM runs WHERE id IN ids
          """, arguments: [try encoded(ids)])
      let refs = Set(known.map { $0["ref"] as String })
      return (Set(known.map { $0["thread_id"] as String }).sorted(), refs.isSuperset(of: ids))
    }
  }

  /// Of these talks, those in which the owner has read the last answer, or the end of the last run when that said
  /// nothing. One of which nobody knows that is left out, as when the number of its last message is missing.
  public func read(among talks: [ThreadId]) async throws -> [ThreadId] {
    try await db.read { db in
      try talks.filter { talk in
        guard let mark = try readUpTo(talk, db) else { return false }
        let newest = try Row.fetchOne(
          db,
          sql: """
            SELECT seq FROM messages WHERE thread_id = ? AND role != 'owner' AND \(isSaid)
            ORDER BY position DESC LIMIT 1
            """, arguments: [talk])
        if let newest {
          guard let seq = newest["seq"] as Int?, seq <= mark else { return false }
        } else if try silentEnd(in: talk, after: 0, db) == nil {
          return false
        }
        return try silentEnd(in: talk, after: mark, db) == nil
      }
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

  /// Counts from now on what SQLite does, for the test of a long thread.
  func countSteps() async throws -> StepCount {
    let count = StepCount()
    try await db.read { db in
      sqlite3_progress_handler(
        db.sqliteConnection, StepCount.each,
        { count in
          Unmanaged<StepCount>.fromOpaque(count!).takeUnretainedValue().add()
          return 0
        }, Unmanaged.passRetained(count).toOpaque())
    }
    return count
  }

  /// Ends quietly when the store closes, as it does when the phone locks. A single look that fails ends nothing: when a
  /// task is cancelled while it writes, SQLite can break off the look that follows that write. It begins anew then, with
  /// what holds now, or the screen would stay as it was for as long as it is open.
  func stream<T: Sendable & Equatable>(
    _ fetch: @escaping @Sendable (Database) throws -> T
  ) -> AsyncStream<T> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: T.self, bufferingPolicy: .bufferingNewest(1))
    let observation = ValueObservation.tracking(fetch).removeDuplicates()
    let task = Task { [db] in
      var last: T?
      var failures = 0
      while failures < Self.looksInVain, !Task.isCancelled {
        do {
          for try await value in observation.values(in: db) {
            failures = 0
            if value != last { continuation.yield(value) }
            last = value
          }
          break
        } catch { failures += 1 }
      }
      continuation.finish()
    }
    continuation.onTermination = { _ in task.cancel() }
    return stream
  }

  /// So often in a row nothing can be read before a store counts as closed.
  private static let looksInVain = 3
}

/// The steps of SQLite's machine. They are the same on every computer, however busy it is. Each statement counts by whole
/// hundreds.
final class StepCount: Sendable {
  static let each: Int32 = 100
  private let steps = Mutex(0)

  fileprivate func add() { steps.withLock { $0 += Int(Self.each) } }

  /// Those since the last look.
  func take() -> Int {
    steps.withLock {
      defer { $0 = 0 }
      return $0
    }
  }
}

/// What an open thread has decoded already. A row is decoded again only when its text changed.
public final class ThreadCache: Sendable {
  private struct Kept: Sendable {
    let json: String
    let record: any Sendable
  }
  private let kept = Mutex<[String: Kept]>([:])
  /// How many rows were decoded, for the test that counts them.
  let decodes = Mutex(0)

  public init() {}

  func record<T: Decodable & Sendable>(_ id: String, _ json: String) throws -> T {
    if let kept = kept.withLock({ $0[id] }), kept.json == json, let record = kept.record as? T {
      return record
    }
    let record = try decoded(T.self, json)
    decodes.withLock { $0 += 1 }
    kept.withLock { $0[id] = Kept(json: json, record: record) }
    return record
  }
}

/// The message with which a page of a talk begins, from one look at the store to the next.
/// Whoever shows the talk has it.
public final class PageStart: Sendable {
  private let first = Mutex<MessageRecord?>(nil)

  public init() {}

  fileprivate func keep(_ message: MessageRecord?) { first.withLock { $0 = message } }

  /// How many messages there are from it on, also when it was said in a thread that this one goes on from.
  fileprivate func reach(in id: ThreadId, _ db: Database) throws -> Int {
    guard let first = first.withLock({ $0 }) else { return 0 }
    var seen: Set<ThreadId> = []
    var (thread, end, count) = (id, String?.none, 0)
    while seen.insert(thread).inserted {
      let isLast = thread == first.threadId
      count +=
        try Int.fetchOne(
          db,
          sql: """
            SELECT count(*) FROM messages
            WHERE thread_id = ?1 AND position >= ?2 AND (?3 IS NULL OR position <= ?3)
            """, arguments: [thread, isLast ? position(first.id) : "", end]) ?? 0
      let records: [ThreadRecord] = try rows(
        db, "SELECT opened(json) FROM threads WHERE id = ?", [thread])
      guard !isLast, let from = records.first?.forkedFrom else { break }
      (thread, end) = (from.threadId, position(from.messageId))
    }
    return count
  }
}

private func content(
  _ id: ThreadId, limit: Int, card: CardId? = nil, notes: Set<String> = [], _ db: Database,
  _ cache: ThreadCache = ThreadCache()
) throws -> ThreadContent {
  func rows<T: Decodable & Sendable>(_ sql: String, _ arguments: StatementArguments) throws -> [T] {
    try Row.fetchAll(db, sql: sql, arguments: arguments)
      .map { try cache.record($0["id"], $0["json"]) }
  }
  var content = ThreadContent()
  content.thread = try rows("SELECT id, opened(json) AS json FROM threads WHERE id = ?", [id]).first
  if content.thread != nil {
    content.isKnown = true
  } else {
    content.isKnown = try Bool.fetchOne(db, sql: "SELECT needs_snapshot FROM link") == false
  }
  // One more than the page is asked for, and whoever wants all of them names the largest number there is.
  let limit = min(limit, .max - 1)
  let messages: [MessageRecord] = try rows(
    """
    SELECT id, opened(json) AS json FROM messages WHERE thread_id = ? ORDER BY position DESC LIMIT ?
    """,
    [id, limit + 1])
  content.more = messages.count > limit
  content.messages = messages.prefix(limit).reversed()
  let from = content.more ? content.messages.first.map { position($0.id) } ?? "" : ""
  let onPage = "thread_id = ? AND position >= ?" + (card == nil ? "" : " OR id = ?")
  var page: StatementArguments = [id, from]
  if let card { page += [card] }
  content.cards = try rows(
    "SELECT id, opened(json) AS json FROM cards WHERE \(onPage) ORDER BY position", page)
  // A finished notice can be opened long after both cards left the current page.
  // Include just the next comparison or request boundary, even when the same run was asked twice.
  // A notice of why nobody was asked, or of a request that a tap took back, is no boundary.
  if let card, let pinned = content.cards.first, pinned.id == card, position(card) < from,
    pinned.threadId == id, pinned.createdBy == .engine, pinned.state == .resolved,
    pinned.resolvedBy == nil, case .notice(let notice) = pinned.body,
    notice.code == "second_opinion_over", notice.actions.isEmpty, let run = pinned.runId
  {
    let following: [CardRecord] = try rows(
      """
      SELECT id, opened(json) AS json FROM cards
      WHERE thread_id = ? AND position > ? AND position < ?
        AND kind IN ('view', 'notice') AND opened(json) ->> '$.runId' = ?
        AND opened(json) ->> '$.createdBy' = 'engine'
        AND (kind = 'view' OR opened(json) ->> '$.body.code' = 'second_opinion'
          OR (opened(json) ->> '$.body.code' = 'second_opinion_over'
            AND opened(json) ->> '$.state' = 'resolved' AND opened(json) ->> '$.resolvedBy' IS NULL
            AND json_array_length(opened(json), '$.body.actions') = 0))
      ORDER BY position LIMIT 1
      """, [id, position(card), from, run])
    content.cards.insert(contentsOf: following, at: 1)
  }
  content.drafts = try rows(
    """
    SELECT id, opened(json) AS json FROM drafts
    WHERE card_id IN (SELECT id FROM cards WHERE \(onPage))
    """, page)
  let named = content.cards.compactMap(actionId) + content.drafts.compactMap(\.actionId)
  for row in try Row.fetchAll(
    db, sql: "SELECT id, state FROM actions WHERE id IN (SELECT value FROM json_each(?))",
    arguments: [encoded(named)])
  {
    content.actions[row["id"]] = ActionState(rawValue: row["state"])
  }
  content.outbox = try XinuStore.outbox(db, where: "thread_id = ?", [id])
  content.run = try run(id, db)
  content.asides = try Row.fetchAll(
    db,
    sql: """
      SELECT r.id AS id, state, needs, opened(reason) AS reason, opened(progress) AS progress, until_at,
        started_at, opened(a.bot) AS bot
      FROM asides a JOIN runs r ON r.id = a.run_id
      WHERE a.thread_id = ? AND r.thread_id != a.thread_id
        AND state IN ('queued', 'running', 'needs_owner')
      ORDER BY started_at, r.id
      """, arguments: [id]
  ).map { AsideRun(run: RunStatus($0), guest: $0["bot"]) }
  let legs: [EventFrame] = try rows(
    """
    SELECT 'event ' || seq AS id, opened(json) AS json FROM events
    WHERE thread_id = ? AND type = 'run.leg' AND json IS NOT NULL ORDER BY seq DESC LIMIT \(mostLegs)
    """, [id])
  content.legs = legs.reversed()
  content.orders = try orders(id, newest: messages, db, cache)
  if !notes.isEmpty {
    content.notes = try rows(
      """
      SELECT 'event ' || seq AS id, opened(json) AS json FROM events
      WHERE thread_id = ? AND json IS NOT NULL AND type IN (SELECT value FROM json_each(?))
        AND opened(json) ->> '$.payload.messageId' IN (SELECT value FROM json_each(?)) ORDER BY seq
      """, [id, encoded(notes.sorted()), encoded(content.messages.map(\.id))])
  }
  content.lastSeq = try lastSeq(id, db)
  try goOn(&content, id, room: limit - content.messages.count, db, cache)
  return content
}

/// Work of a day has a few dozen parts.
private let mostLegs = 200
/// An act has up to four events, so these are the last hundred or more. Each has to be opened to see what it says.
private let mostActEvents = 400

private func orders(
  _ id: ThreadId, newest: [MessageRecord], _ db: Database, _ cache: ThreadCache
) throws -> [OwnersOrder] {
  let done: [EventFrame] = try Row.fetchAll(
    db,
    sql: """
      SELECT 'event ' || seq AS id, decoded FROM (
        SELECT seq, opened(json) AS decoded FROM events
        WHERE thread_id = ? AND type = 'action.state' AND json IS NOT NULL
        ORDER BY seq DESC LIMIT \(mostActEvents))
      WHERE decoded ->> '$.payload.state' = 'confirmed'
        AND decoded ->> '$.payload.ordered.text' IS NOT NULL
      ORDER BY seq
      """, arguments: [id]
  ).map { try cache.record($0["id"], $0["decoded"]) }
  guard !done.isEmpty else { return [] }
  // The page query already read one extra message to decide whether there is more.
  var offsets: [MessageId: Int] = [:]
  for (index, message) in newest.enumerated() { offsets[message.id] = index }
  return try done.compactMap { event in
    guard case .actionState(let act) = event.payload, let ordered = act.ordered else { return nil }
    if let index = offsets[ordered.messageId] {
      return OwnersOrder(
        action: act.actionId, at: event.at, text: ordered.text, message: newest[index],
        back: index + 1)
    }
    let message: MessageRecord? = try Row.fetchOne(
      db, sql: "SELECT id, opened(json) AS json FROM messages WHERE id = ? AND thread_id = ?",
      arguments: [ordered.messageId, id]
    ).map { try cache.record($0["id"], $0["json"]) }
    return OwnersOrder(
      action: act.actionId, at: event.at, text: ordered.text, message: message,
      back: message == nil ? 0 : nil)
  }
}

/// Puts before a thread what was said in those that it goes on from, as far as there is room and as this device has it.
/// One before another is looked at only when nothing between the two is missing.
private func goOn(
  _ content: inout ThreadContent, _ id: ThreadId, room: Int, _ db: Database, _ cache: ThreadCache
) throws {
  var room = room
  var seen: Set<ThreadId> = [id]
  var (last, fork) = (id, content.thread?.forkedFrom)
  while !content.more {
    guard try isWhole(last, db) else {
      content.older = last
      return
    }
    guard let from = fork, seen.insert(from.threadId).inserted else { return }
    let page: [MessageRecord] = try Row.fetchAll(
      db,
      sql: """
        SELECT id, opened(json) AS json FROM messages WHERE thread_id = ? AND position <= ?
        ORDER BY position DESC LIMIT ?
        """, arguments: [from.threadId, position(from.messageId), room + 1]
    ).map { try cache.record($0["id"], $0["json"]) }
    content.more = page.count > room
    content.earlier = Array(page.prefix(room).reversed()) + content.earlier
    room -= min(room, page.count)
    last = from.threadId
    let before: [ThreadRecord] = try rows(
      db, "SELECT opened(json) FROM threads WHERE id = ?", [last])
    fork = before.first?.forkedFrom
  }
}

/// Whether this device has a thread from its first event on: it saw it begin, or it has read back to the start.
private func isWhole(_ thread: ThreadId, _ db: Database) throws -> Bool {
  try Bool.fetchOne(
    db,
    sql: "SELECT EXISTS (SELECT 1 FROM history WHERE thread_id = ? AND is_whole)",
    arguments: [thread]) ?? false
}

/// What the owner is asked. A list of what was asked before has these.
private let asked =
  """
  kind IN ('approval', 'question', 'draft', 'challenge', 'sign_in', 'proposal', 'grant_renewal', 'mandate',
    'reminder')
  """
/// Open cards of these wait for the owner. The daemon counts the same ones (`daemon/src/store/inbox.ts`): no notice of
/// what was done and can be taken back, a digest only while something in it asks, and found files only when a run
/// waits for the choice. An errand stays open even at steps where the bot has the next turn.
private let waits = """
  (\(asked) OR (kind = 'notice' AND opened(json) ->> '$.body.code' NOT IN ('files_changed', 'reminder_made',
      'reminder_changed', 'daypart_changed', 'attention_less', 'attention_held', 'second_opinion',
      'second_opinion_over'))
    OR (kind = 'files' AND opened(json) ->> '$.body.waits' = 1)
    OR (kind = 'errand' AND opened(json) ->> '$.body.step' IN (
      'proposed', 'sheet', 'more', 'class', 'puzzle', 'sign_in', 'view', 'unconfirmed', 'handed_over'))
    OR (kind = 'call' AND opened(json) ->> '$.body.step' IN ('number', 'code', 'sheet'))
    OR (kind = 'digest' AND EXISTS (
      SELECT 1 FROM json_each(opened(cards.json), '$.body.items')
      WHERE value ->> '$.asksOwner' AND value ->> '$.done' IS NOT 1)))
  """

private func readCard(_ id: CardId, _ db: Database) throws -> CardRecord? {
  try rows(db, "SELECT opened(json) FROM cards WHERE id = ?", [id]).first
}

private func readSigningCard(_ id: CardId, _ proposal: ActionId?, _ db: Database) throws
  -> SigningCard
{
  let card = try readCard(id, db)
  guard let proposal else {
    return SigningCard(card: card, superseded: false, snapshotGeneration: nil)
  }
  let row = try Row.fetchOne(
    db,
    sql: """
      SELECT snapshot_generation, (SELECT state FROM actions WHERE id = ?) AS state FROM link
      """, arguments: [proposal])!
  return SigningCard(
    card: card, superseded: row["state"] as String? == ActionState.superseded.rawValue,
    snapshotGeneration: row["snapshot_generation"])
}

private func actionId(_ card: CardRecord) -> ActionId? {
  switch card.body {
  case .approval(let body): body.actionId
  case .draft(let body): body.actionId
  default: nil
  }
}

/// Not what long work wrote down for itself between two parts.
private let isSaid = "opened(json) ->> '$.blocks[#-1].checkpoint' IS NOT 1"

/// How far the owner has read, on any device.
private func readUpTo(_ thread: ThreadId, _ db: Database) throws -> Int? {
  try XinuStore.state(db, "read:\(thread)").flatMap {
    try? decoded(ReadMark.self, encoded($0.value)).seq
  }
}

private func summary(_ thread: ThreadRecord, _ db: Database) throws -> ThreadSummary {
  let last: MessageRecord? = try rows(
    db,
    """
    SELECT opened(json) FROM messages WHERE thread_id = ? AND \(isSaid)
      ORDER BY position DESC LIMIT 1
    """, [thread.id]
  ).first
  let mark = try readUpTo(thread.id, db)
  let isUnread = try Bool.fetchOne(
    db,
    sql: """
      SELECT EXISTS (SELECT 1 FROM messages WHERE thread_id = ? AND role != 'owner' AND seq > ?
        AND \(isSaid))
      """, arguments: [thread.id, mark ?? 0])
  let waiting = try Int.fetchOne(
    db,
    sql: """
      SELECT count(*) FROM cards WHERE thread_id = ? AND state = 'open'
        AND \(waits)
      """, arguments: [thread.id])
  return ThreadSummary(
    thread: thread, last: last, run: try run(thread.id, db),
    unread: isUnread ?? false, waiting: waiting ?? 0)
}

/// The run at work, else the one that waits, else the last one. Stop means this one.
private func run(_ thread: ThreadId, _ db: Database) throws -> RunStatus? {
  try Row.fetchOne(
    db,
    sql: """
      SELECT id, state, needs, opened(reason) AS reason, opened(progress) AS progress, until_at,
        started_at
      FROM runs
      WHERE thread_id = ?
      ORDER BY state IN ('running', 'needs_owner') DESC, state = 'queued' DESC, seq DESC LIMIT 1
      """, arguments: [thread]
  ).map(RunStatus.init)
}

private func lastSeq(_ thread: ThreadId, _ db: Database) throws -> Int? {
  let shown = try Int.fetchOne(
    db,
    sql: """
      SELECT max(s) FROM (SELECT max(seq) s FROM messages WHERE thread_id = ?1
        UNION ALL SELECT max(seq) FROM cards WHERE thread_id = ?1)
      """, arguments: [thread])
  if shown == nil {
    // The numbers of these are asked for, and one of them can be higher.
    let hasMessages = try Bool.fetchOne(
      db, sql: "SELECT EXISTS (SELECT 1 FROM messages WHERE thread_id = ?)", arguments: [thread])
    if hasMessages == true { return nil }
  }
  return try silentEnd(in: thread, after: shown ?? 0, db) ?? shown
}

/// The number of the last run after this one that ended without a word of the bot. Its end is what the owner is told, and
/// so it is read with the talk. The daemon goes by the same number (`isAfter` in `daemon/src/gateway/push/sender.ts`).
private func silentEnd(in thread: ThreadId, after seq: Int, _ db: Database) throws -> Int? {
  let ended = try Row.fetchAll(
    db,
    sql: """
      SELECT id, seq FROM runs WHERE thread_id = ? AND seq > ?
        AND state IN ('succeeded', 'failed', 'out_of_budget', 'outcome_unknown') ORDER BY seq DESC
      """, arguments: [thread, seq])
  for run in ended {
    let id: String = run["id"]
    // The newest first, for there its words stand.
    let words = try Int.fetchOne(
      db,
      sql: """
        SELECT 1 FROM messages WHERE thread_id = ? AND role = 'bot' AND run_id = ?
        ORDER BY position DESC LIMIT 1
        """, arguments: [thread, id])
    if words == nil { return run["seq"] }
  }
  return nil
}

private func order(_ summary: ThreadSummary) -> String {
  position(summary.last?.id ?? summary.thread.id)
}

func rows<T: Decodable>(
  _ db: Database, _ sql: String, _ arguments: StatementArguments = []
) throws -> [T] {
  try String.fetchAll(db, sql: sql, arguments: arguments).map { try decoded(T.self, $0) }
}
