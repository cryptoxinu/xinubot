import Foundation
import GRDB
import XinuProtocol

public enum OutboxState: String, Codable, Sendable {
  case queued, sending, accepted, refused, expired
  /// Made before this device was paired again. It goes only when the owner taps it.
  case held
  /// Written for another Mac. It is here to be read and copied, and goes nowhere.
  case kept
}

/// Something the owner did that the daemon has not taken yet.
public struct Mutation: Codable, Sendable, Equatable {
  public enum Kind: String, Codable, Sendable, CaseIterable {
    case message, answer, decision, denial, cancel, seen, other
    /// A standing permission is taken back.
    case revoke
    /// The owner opened the app with their face (R-703). It goes before what they ordered after it, which counts only
    /// once the daemon knows of it.
    case opening

    /// What ends something. It never waits behind the rest.
    public static let urgent: Set<Kind> = [.cancel, .denial, .revoke]
    public var isUrgent: Bool { Self.urgent.contains(self) }
  }

  public let kind: Kind
  /// Method and path, such as `POST /threads/thr_1/messages`.
  public let route: String
  /// Without `clientOpId`, which the outbox adds.
  public let body: JSONObject
  public var expiresAt: Millis?
  public var threadId: ThreadId?
  public var cardId: CardId?

  public init(
    kind: Kind, route: String, body: JSONObject = [:], expiresAt: Millis? = nil,
    threadId: ThreadId? = nil, cardId: CardId? = nil
  ) {
    self.kind = kind
    self.route = route
    self.body = body
    self.expiresAt = expiresAt
    self.threadId = threadId
    self.cardId = cardId
  }
}

extension Mutation {
  /// The answer to one can be that nothing was started.
  public var isTapOnView: Bool { route.hasPrefix("POST /views/") && route.hasSuffix("/act") }

  var blocks: [MessageBlock] {
    guard let blocks = body["blocks"] else { return [] }
    return (try? decoded([MessageBlock].self, encoded(blocks))) ?? []
  }

  var files: [Sha256] {
    blocks.compactMap { if case .attachment(let file) = $0 { file.blob } else { nil } }
  }
}

public struct OutboxItem: Sendable, Equatable, Identifiable {
  /// The `clientOpId`, the same at every try.
  public let id: String
  public let epoch: Int
  public let mutation: Mutation
  public let state: OutboxState
  public let createdAt: Millis
  public let lastError: ErrorCode?
  /// What the daemon takes at most, when it refused the item for its size.
  public let maxBytes: Int?

  init(_ row: Row) throws {
    id = row["client_op_id"]
    epoch = row["epoch"]
    state = OutboxState(rawValue: row["state"]) ?? .queued
    createdAt = row["created_at"]
    maxBytes = row["max_bytes"]
    lastError = (row["last_error"] as String?).map(ErrorCode.init(rawValue:))
    mutation = Mutation(
      kind: Mutation.Kind(rawValue: row["kind"]) ?? .other, route: row["route"],
      body: try decoded(JSONObject.self, row["body"]), expiresAt: row["expires_at"],
      threadId: row["thread_id"], cardId: row["card_id"])
  }

  /// It goes by itself as soon as it can.
  public var isOnItsWay: Bool { state == .queued || state == .sending }
  /// The Mac took nothing of it, as the app was closed when it was said or a day has passed. It goes as soon as the owner has
  /// opened the app with their face, and nothing of it is lost (R-703).
  public var waitsForOwner: Bool { state == .queued && lastError == .needsApproval }

  /// The outbox adds names of its own to the body.
  func isOne(of other: Mutation) -> Bool {
    mutation.kind == other.kind && mutation.route == other.route
      && other.body.allSatisfy { mutation.body[$0.key] == $0.value }
  }

  /// The opening of the app in which the owner wrote this message or answer.
  public var session: String? {
    if case .object(let proof)? = mutation.body["session"], case .string(let id)? = proof["id"] {
      id
    } else {
      nil
    }
  }
  /// Of an opening: its session, as the owner signed it.
  public var opens: String? {
    guard case .object(let signed)? = mutation.body["opened"],
      case .string(let text)? = signed["body"],
      let said = try? decoded(JSONObject.self, text), case .string(let id)? = said["sessionId"]
    else { return nil }
    return id
  }

  /// The blocks of a message that waits.
  public var blocks: [MessageBlock] { mutation.blocks }
  /// The files that it owns, by digest.
  public var files: [Sha256] { mutation.files }
  /// Only an explicit side question carries this flag. Older messages omit it.
  public var isBeside: Bool { mutation.body["beside"] == .bool(true) }
  /// As it stood in the composer. What was shared from another app stood in none, and stays marked as such.
  public var unsent: UnsentText { UnsentText(blocks) }
}

public enum OutboxError: Error, Equatable { case full }

public enum OutboxLimits {
  public static let items = 50
  /// Stop and Deny have as much room again, which nothing else can fill, and leave before everything else.
  public static let urgent = 50
  public static let age: Millis = 48 * 60 * 60 * 1000
  /// An ordinary message with files is tried for a day (R-182). An order can bring its files again.
  public static let ageWithFiles: Millis = 24 * 60 * 60 * 1000
}

/// The names of the kinds are the app's own.
private func isOne(of kinds: Set<Mutation.Kind>) -> String {
  "(kind IN (\(kinds.map { "'\($0.rawValue)'" }.sorted().joined(separator: ", "))))"
}
private let urgent = isOne(of: Mutation.Kind.urgent)
/// Null in a message that did not leave yet.
private let revisionKey = "composerRev"

extension Store {
  /// With `emptying` the unsent text of that thread goes in the same step, if it still is that text. So what the owner
  /// wrote is always in one of the two places.
  public func enqueue(
    _ mutation: Mutation, id: UUID, at now: Millis,
    emptying composer: (text: UnsentText, thread: ThreadId)? = nil
  ) async throws {
    try await db.write { db in
      let isUrgent = mutation.kind.isUrgent
      if [.cancel, .revoke].contains(mutation.kind) {
        // A new tap on Stop, or on "Take back", takes the place of one that got nowhere.
        try db.execute(
          sql: """
            DELETE FROM outbox WHERE kind = ? AND opened(route) = ?
              AND state IN ('held', 'refused', 'expired')
            """, arguments: [mutation.kind.rawValue, mutation.route])
      }
      try dropRefused(before: mutation, db)
      if mutation.kind == .opening { return try put(opening: mutation, id: id, at: now, db) }
      let waiting = try Int.fetchOne(
        db,
        sql: """
          SELECT count(*) FROM outbox
          WHERE state IN ('queued', 'sending', 'held') AND \(urgent) = ? AND kind != 'opening'
          """, arguments: [isUrgent])!
      guard waiting < (isUrgent ? OutboxLimits.urgent : OutboxLimits.items) else {
        throw OutboxError.full
      }
      // The daemon clears its copy of the text with the message. One that waits for its files can take a day, and until
      // then another device would offer words that were sent. So this device puts the empty text itself.
      // Without a composer nothing is emptied, and the daemon refuses a field that the route does not have.
      let isCleared =
        composer.map { $0.thread == mutation.threadId && mutation.files.isEmpty } ?? false
      try put(mutation, id: id, at: now, namesRevision: isCleared, db)
      if let composer {
        try emptyComposer(composer.thread, of: composer.text, isCleared: isCleared, db)
      }
      let names = try mutation.files.flatMap { [$0] + (try partners(of: $0, db)) }
      db.afterNextTransaction { [files] _ in names.forEach(files.settle) }
    }
  }

  /// One row for each opening of which an order still waits, and the newest one. So they never fill the list, and an app
  /// that is opened a hundred times without a connection says it once.
  private func put(opening: Mutation, id: UUID, at now: Millis, _ db: Database) throws {
    let named = Set(
      try XinuStore.outbox(
        db, where: "kind IN ('message', 'answer') AND state IN ('queued', 'sending', 'held')"
      ).compactMap(\.session))
    for old in try XinuStore.outbox(db, where: "kind = 'opening'")
    where old.state != .sending && !named.contains(old.opens ?? "") {
      try db.execute(sql: "DELETE FROM outbox WHERE client_op_id = ?", arguments: [old.id])
    }
    try put(opening, id: id, at: now, db)
  }

  /// The daemon does not take this opening. It goes, and with it the proofs that were made in it: what the owner
  /// ordered goes on without one, as it did before there was a lock.
  public func drop(opening id: String) async throws {
    try await db.write { db in
      guard
        let opening = try XinuStore.outbox(db, where: "client_op_id = ? AND kind = 'opening'", [id])
          .first
      else { return }
      for item in try XinuStore.outbox(
        db, where: "kind IN ('message', 'answer') AND state IN ('queued', 'sending')")
      where item.session != nil && item.session == opening.opens {
        try prove(item, nil, db)
      }
      try db.execute(sql: "DELETE FROM outbox WHERE client_op_id = ?", arguments: [id])
    }
  }

  /// A tap on a view that was taken now. The reason why an earlier one was not is of no use any more.
  public func took(_ tap: Mutation) async throws {
    try await db.write { try dropRefused(before: tap, $0) }
  }

  private func dropRefused(before tap: Mutation, _ db: Database) throws {
    guard tap.isTapOnView else { return }
    try db.execute(
      sql: "DELETE FROM outbox WHERE opened(route) = ? AND state IN ('refused', 'expired')",
      arguments: [tap.route])
  }

  private func put(
    _ mutation: Mutation, id: UUID, at now: Millis, namesRevision: Bool = false, _ db: Database
  ) throws {
    let epoch = try XinuStore.link(db).epoch
    var body = mutation.body
    body["clientOpId"] = .string(id.uuidString.lowercased())
    // A Stop can wait a long time. It ends only what this device knew of at the tap.
    if mutation.kind == .cancel {
      body["knownSeq"] = .integer(Int64(try XinuStore.link(db).lastSeq))
    }
    if namesRevision { body[revisionKey] = .null }
    let hasFiles = mutation.kind == .message && !mutation.files.isEmpty
    let keepsOrder =
      (mutation.kind == .message || mutation.kind == .answer) && body["session"] != nil
    let end = hasFiles && !keepsOrder ? now + OutboxLimits.ageWithFiles : mutation.expiresAt
    try db.execute(
      sql: """
        INSERT INTO outbox (client_op_id, epoch, kind, route, body, state, created_at, expires_at, thread_id, card_id, keeps_order)
        VALUES (?, ?, ?, sealed(?), sealed(?), 'queued', ?, ?, ?, ?, ?)
        """,
      arguments: [
        id.uuidString.lowercased(), epoch, mutation.kind.rawValue, mutation.route,
        try encoded(body), now, end, mutation.threadId, mutation.cardId, keepsOrder,
      ])
  }

  /// Whether a mutation with this id waits here or its message has come back from the daemon.
  public func knows(op id: UUID) async throws -> Bool {
    let op = id.uuidString.lowercased()
    return try await db.read { db in
      try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM outbox WHERE client_op_id = ?)
            OR EXISTS (SELECT 1 FROM messages WHERE client_op_id = ?)
          """, arguments: [op, op]) ?? false
    }
  }

  public func outbox() async throws -> [OutboxItem] {
    try await db.read { try XinuStore.outbox($0) }
  }

  /// The next item to send, marked as being sent. A message waits until the daemon has its files, and later ones of the
  /// same thread wait behind it. Everything else passes it. A permission that was taken back goes out in every epoch.
  public func nextToSend(
    at now: Millis, only kinds: Set<Mutation.Kind>? = nil
  ) async throws -> OutboxItem? {
    try await db.write { [files] db in
      try expire(at: now, db)
      let epoch = try XinuStore.link(db).epoch
      let filter = kinds.map { "AND " + isOne(of: $0) } ?? ""
      let rows = try Row.fetchCursor(
        db,
        sql: """
          SELECT \(outboxColumns) FROM outbox WHERE state IN ('queued', 'sending')
            AND (epoch = ? OR kind = 'revoke') \(filter)
          ORDER BY \(urgent) DESC, kind = 'opening' DESC, n
          """, arguments: [epoch])
      var held: Set<ThreadId?> = []
      var next: OutboxItem?
      while next == nil, let row = try rows.next() {
        let item = try OutboxItem(row)
        guard item.mutation.kind == .message else {
          next = item
          break
        }
        guard !item.waitsForOwner else {
          held.insert(item.mutation.threadId)
          continue
        }
        guard !held.contains(item.mutation.threadId) else { continue }
        if try item.files.allSatisfy({ try isUp($0, at: now, db) || !files.holds($0) }) {
          next = item
        } else {
          held.insert(item.mutation.threadId)
        }
      }
      guard let next else { return nil }
      try db.execute(
        sql: "UPDATE outbox SET state = 'sending' WHERE client_op_id = ?", arguments: [next.id])
      return try nameRevision(next, db)
    }
  }

  /// A message that leaves for the first time names the revision whose text it took, so that only that one is cleared.
  /// Until then a put of the same text can still be on its way. Words typed since are left alone, and later tries have
  /// the same bytes.
  private func nameRevision(_ item: OutboxItem, _ db: Database) throws -> OutboxItem {
    guard item.mutation.body[revisionKey] == .null else { return item }
    var body = item.mutation.body
    body.removeValue(forKey: revisionKey)
    if let thread = item.mutation.threadId {
      let composer = try XinuStore.composer(thread, db)
      if composer.text.isEmpty, composer.baseRev > 0 {
        body[revisionKey] = .integer(Int64(composer.baseRev))
      }
    } else {
      // Older apps also left this marker on actions without a thread. Only fix one still waiting
      // for its first send. A lost reply leaves it in 'sending' and the next try owes the same bytes.
      guard item.state == .queued, item.mutation.kind != .message else { return item }
    }
    let row = try Row.fetchOne(
      db,
      sql: "UPDATE outbox SET body = sealed(?) WHERE client_op_id = ? RETURNING \(outboxColumns)",
      arguments: [encoded(body), item.id])!
    return try OutboxItem(row)
  }

  /// What an older daemon does not know is left out before the item goes for the first time, and stays out.
  public func shorten(_ id: String, to body: JSONObject) async throws {
    try await db.write { db in
      try db.execute(
        sql: "UPDATE outbox SET body = sealed(?) WHERE client_op_id = ?",
        arguments: [encoded(body), id])
    }
  }

  public func settle(
    _ id: String, _ state: OutboxState, error: ErrorCode? = nil, maxBytes: Int? = nil
  ) async throws {
    try await db.write { db in
      try db.execute(
        sql: "UPDATE outbox SET state = ?, last_error = ?, max_bytes = ? WHERE client_op_id = ?",
        arguments: [state.rawValue, error?.rawValue, maxBytes, id])
      guard state == .accepted else { return }
      // A message and a decision stay until their event is here. After a lost answer that event can be the first of
      // the two, so a decision whose card is closed already has nothing left to wait for.
      try db.execute(
        sql: """
          DELETE FROM outbox WHERE client_op_id = ? AND kind != 'message' AND (kind != 'decision'
            OR card_id IS NULL OR EXISTS (SELECT 1 FROM cards WHERE id = outbox.card_id AND state != 'open'))
          """, arguments: [id])
    }
  }

  /// The Mac wants the owner's face before it takes this message. What stood in it of an opening that is over goes out.
  public func waitForOwner(_ id: String) async throws {
    try await db.write { db in
      let found = try XinuStore.outbox(db, where: "client_op_id = ?", [id]).first
      guard let item = found else { return }
      var body = item.mutation.body
      body.removeValue(forKey: "session")
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'queued', last_error = ?, body = sealed(?), keeps_order = 1
          WHERE client_op_id = ? AND kind = 'message' AND state IN ('queued', 'sending')
          """,
        arguments: [ErrorCode.needsApproval.rawValue, encoded(body), id])
    }
  }

  /// The owner has opened the app: what waited for that goes now, oldest first. `proof` is made with the key of this
  /// opening, over the words that wait. Nil: it goes without one. `only`: of all that waits just this one.
  /// Renew old proofs only before a first try. After a lost answer the same bytes must travel again.
  public func ownerIsHere(
    only id: String? = nil, renewingBefore cutoff: Millis? = nil,
    proving proof: @escaping @Sendable (OutboxItem) throws -> JSONValue? = { _ in nil }
  ) async throws {
    try await db.write { db in
      for item in try XinuStore.outbox(db, where: "state = 'queued' AND keeps_order = 1")
      where id == nil || item.id == id {
        if !item.waitsForOwner {
          guard let cutoff, case .object(let session)? = item.mutation.body["session"],
            case .integer(let at)? = session["at"], at < Int64(cutoff)
          else { continue }
        }
        try prove(item, proof(item), db)
      }
    }
  }

  /// It goes without a proof from here on, and without a word of its way, which an older daemon does not know either.
  /// False when it had neither.
  public func unprove(_ id: String) async throws -> Bool {
    try await db.write { db in
      guard
        let item = try XinuStore.outbox(
          db, where: "client_op_id = ? AND kind IN ('message', 'answer')", [id]
        )
        .first,
        item.mutation.body["session"] != nil || item.mutation.body["way"] != nil
      else { return false }
      try prove(item, nil, namesWay: false, db)
      return true
    }
  }

  private func prove(
    _ item: OutboxItem, _ proof: JSONValue?, namesWay: Bool = true, _ db: Database
  ) throws {
    var body = item.mutation.body
    body["session"] = proof
    if !namesWay { body["way"] = nil }
    try db.execute(
      sql:
        "UPDATE outbox SET state = 'queued', last_error = NULL, body = sealed(?) WHERE client_op_id = ?",
      arguments: [encoded(body), item.id])
  }

  /// "Send again" and the tap on a held item: a new time and the present epoch, the same id. A decision is never sent
  /// again (R-044). What may wait only so long may wait as long once more; only an approval ends when it ends.
  public func resend(_ id: String, at now: Millis) async throws {
    try await db.write { db in
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'queued', created_at = ?1, epoch = (SELECT epoch FROM link), last_error = NULL,
            expires_at = CASE WHEN expires_at IS NULL THEN NULL WHEN kind = 'message' THEN ?2
              WHEN kind = 'other' THEN expires_at - created_at + ?1 ELSE expires_at END
          WHERE client_op_id = ?3 AND kind != 'decision' AND state != 'kept'
          """, arguments: [now, now + OutboxLimits.ageWithFiles, id])
    }
  }

  /// Says at each opening which device id speaks. When it is a new one, the store follows in one step, also when the
  /// app was ended right after the new id was saved.
  ///
  /// The daemon knows a repeat by the device that sent it. Under a new device id it would take what is on its way for
  /// something new, so the owner decides about that. What the old approval key signed is worth nothing any more. Revoking
  /// the old device ends that key too; until the Mac has taken it, it waits here. A store in memory does not know the
  /// device before, so `former` names it.
  public func speak(as device: DeviceId, former: DeviceId? = nil, at now: Millis) async throws {
    try await db.write { db in
      let before = try String.fetchOne(db, sql: "SELECT device FROM link") ?? former
      guard before != device else { return }
      try db.execute(sql: "UPDATE link SET device = ?", arguments: [device])
      guard let before else { return }
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'expired' WHERE kind = 'decision' AND state IN ('queued', 'sending', 'held');
          DELETE FROM outbox WHERE kind = 'opening';
          UPDATE outbox SET state = 'held' WHERE state = 'sending' AND kind != 'revoke';
          UPDATE link SET needs_snapshot = 1;
          """)
      try put(
        Mutation(kind: .other, route: "POST /devices/\(before)/revoke"), id: UUID(), at: now, db)
    }
  }

  /// The owner has what they need of the words for the Mac before.
  public func discardKept() async throws {
    try await db.write { try removeWaiting(where: "state = 'kept'", [], $0) }
  }

  /// Leaves of the pairing before only what the owner wrote and did not send, without a place where it could go. What
  /// was half written comes along.
  func keepOnlyWords(_ db: Database) throws {
    let drafts = try String.fetchAll(db, sql: "SELECT opened(json) FROM composer").map {
      try decoded(UnsentText.self, $0)
    }
    for draft in drafts where !draft.isEmpty {
      let blocks =
        (draft.text.isEmpty
          ? []
          : [
            MessageBlock.text(
              TextBlock(
                text: draft.text, inputKind: .typed,
                ranges: draft.ranges.isEmpty ? nil : draft.ranges))
          ])
        + draft.attachments.map(MessageBlock.attachment)
      let body: JSONObject = ["blocks": try decoded(JSONValue.self, encoded(blocks))]
      try db.execute(
        sql: """
          INSERT INTO outbox (client_op_id, epoch, kind, route, body, state, created_at)
          VALUES (?, 0, 'message', sealed(''), sealed(?), 'queued', 0)
          """, arguments: [UUID().uuidString.lowercased(), encoded(body)])
    }
    try db.execute(
      sql: """
        DELETE FROM outbox WHERE kind != 'message' OR state = 'accepted';
        UPDATE outbox SET state = 'kept', route = sealed(''), thread_id = NULL, card_id = NULL, last_error = NULL;
        DELETE FROM composer;
        DELETE FROM quick;
        DELETE FROM half_written;
        DELETE FROM ledger;
        DELETE FROM views;
        DELETE FROM kept_views;
        """)
  }

  public func discard(_ id: String) async throws {
    try await db.write {
      try removeWaiting(
        where: "client_op_id = ? AND state NOT IN ('sending', 'accepted')", [id], $0)
    }
  }

  /// Takes a message back that no try has begun to send, and puts it into the composer in the same step, before what is
  /// there. So it is always in one of the two places. False when it may be with the daemon already.
  public func takeBack(_ id: String, into thread: ThreadId) async throws -> Bool {
    try await db.write { db in
      let filter = "client_op_id = ? AND kind = 'message' AND state = 'queued'"
      guard let item = try XinuStore.outbox(db, where: filter, [id]).first else { return false }
      var composer = try XinuStore.composer(thread, db)
      composer.isBeside = item.isBeside || (composer.isBeside && composer.text.hasWords)
      composer.text = composer.text.after(item.unsent)
      composer.dirty = true
      try putComposer(composer, thread, db)
      try removeWaiting(where: filter, [id], db)
      return true
    }
  }
}

private let outboxColumns = """
  client_op_id, epoch, state, created_at, max_bytes, last_error, kind, opened(route) AS route,
  opened(body) AS body, expires_at, thread_id, card_id
  """

func outbox(_ db: Database, where filter: String = "1", _ arguments: StatementArguments = [])
  throws -> [OutboxItem]
{
  try Row.fetchAll(
    db, sql: "SELECT \(outboxColumns) FROM outbox WHERE \(filter) ORDER BY n", arguments: arguments
  ).map(OutboxItem.init)
}
