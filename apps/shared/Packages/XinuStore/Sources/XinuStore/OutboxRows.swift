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

  /// The outbox adds names of its own to the body.
  func isOne(of other: Mutation) -> Bool {
    mutation.kind == other.kind && mutation.route == other.route
      && other.body.allSatisfy { mutation.body[$0.key] == $0.value }
  }

  /// The blocks of a message that waits.
  public var blocks: [MessageBlock] { mutation.blocks }
  /// The files that it owns, by digest.
  public var files: [Sha256] { mutation.files }
}

public enum OutboxError: Error, Equatable { case full }

public enum OutboxLimits {
  public static let items = 50
  /// Stop and Deny have as much room again, which nothing else can fill, and leave before everything else.
  public static let urgent = 50
  public static let age: Millis = 48 * 60 * 60 * 1000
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
      let waiting = try Int.fetchOne(
        db,
        sql: """
          SELECT count(*) FROM outbox
          WHERE state IN ('queued', 'sending', 'held') AND \(urgent) = ?
          """, arguments: [isUrgent])!
      guard waiting < (isUrgent ? OutboxLimits.urgent : OutboxLimits.items) else {
        throw OutboxError.full
      }
      let isCleared = composer != nil && composer?.thread == mutation.threadId
      try put(mutation, id: id, at: now, namesRevision: isCleared, db)
      if let composer {
        try emptyComposer(composer.thread, of: composer.text, isCleared: isCleared, db)
      }
    }
    mutation.files.forEach(files.settle)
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
    try db.execute(
      sql: """
        INSERT INTO outbox (client_op_id, epoch, kind, route, body, state, created_at, expires_at, thread_id, card_id)
        VALUES (?, ?, ?, sealed(?), sealed(?), 'queued', ?, ?, ?, ?)
        """,
      arguments: [
        id.uuidString.lowercased(), epoch, mutation.kind.rawValue, mutation.route,
        try encoded(body), now, mutation.expiresAt, mutation.threadId, mutation.cardId,
      ])
  }

  public func outbox() async throws -> [OutboxItem] {
    try await db.read { try XinuStore.outbox($0) }
  }

  /// The next item to send, marked as being sent. What is too old, and a decision past its approval, expires here. A
  /// permission that was taken back never grows too old, and goes out in every epoch: the owner relies on it, and late is
  /// better than not at all. That a device goes is never too old either: after new keys nobody would say it again, and the
  /// old one would stay on the list.
  public func nextToSend(
    at now: Millis, only kinds: Set<Mutation.Kind>? = nil
  ) async throws -> OutboxItem? {
    try await db.write { db in
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'expired'
          WHERE state IN ('queued', 'sending') AND (expires_at <= ?2
            OR (created_at < ?1 AND kind != 'revoke'
              AND opened(route) NOT GLOB 'POST /devices/*/revoke'))
          """, arguments: [now - OutboxLimits.age, now])
      let epoch = try XinuStore.link(db).epoch
      let filter = kinds.map { "AND " + isOne(of: $0) } ?? ""
      guard
        let row = try Row.fetchOne(
          db,
          sql: """
            SELECT \(outboxColumns) FROM outbox WHERE state IN ('queued', 'sending')
              AND (epoch = ? OR kind = 'revoke') \(filter)
            ORDER BY \(urgent) DESC, n LIMIT 1
            """, arguments: [epoch])
      else { return nil }
      try db.execute(
        sql: "UPDATE outbox SET state = 'sending' WHERE client_op_id = ?",
        arguments: [row["client_op_id"] as String])
      return try nameRevision(OutboxItem(row), db)
    }
  }

  /// A message that leaves for the first time names the revision whose text it took, so that only that one is cleared.
  /// Until then a put of the same text can still be on its way. Words typed since are left alone, and later tries have
  /// the same bytes.
  private func nameRevision(_ item: OutboxItem, _ db: Database) throws -> OutboxItem {
    guard item.mutation.body[revisionKey] == .null, let thread = item.mutation.threadId else {
      return item
    }
    let composer = try XinuStore.composer(thread, db)
    var body = item.mutation.body
    body.removeValue(forKey: revisionKey)
    if composer.text.isEmpty, composer.baseRev > 0 {
      body[revisionKey] = .integer(Int64(composer.baseRev))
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

  /// "Send again" and the tap on a held item: a new time and the present epoch, the same id. A decision is never sent
  /// again (R-044). What may wait only so long may wait as long once more; only an approval ends when it ends.
  public func resend(_ id: String, at now: Millis) async throws {
    try await db.write { db in
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'queued', created_at = ?, epoch = (SELECT epoch FROM link), last_error = NULL,
            expires_at = iif(kind = 'other', expires_at - created_at + ?, expires_at)
          WHERE client_op_id = ? AND kind != 'decision' AND state != 'kept'
          """, arguments: [now, now, id])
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
          ? [] : [MessageBlock.text(TextBlock(text: draft.text, inputKind: .typed))])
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
        DELETE FROM half_written;
        DELETE FROM ledger;
        DELETE FROM views;
        DELETE FROM kept_views;
        """)
  }

  public func discard(_ id: String) async throws {
    try await db.write { try removeWaiting(where: "client_op_id = ?", [id], $0) }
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
