import Foundation
import XinuProtocol

/// Reads what a newer daemon may send. A card whose body this version cannot read becomes an unknown card, which the
/// framework draws as "Update the app"; another event that cannot be read is kept and skipped.
enum Lenient {
  static func event(_ value: JSONValue) -> EventFrame? {
    if let event: EventFrame = decode(value) { return event }
    guard case .object(var fields) = value, case .string(let type)? = fields["type"] else {
      return nil
    }
    if case .object(var payload)? = fields["payload"], let card = payload["card"] {
      payload["card"] = unreadable(card)
      fields["payload"] = .object(payload)
      if let event: EventFrame = decode(.object(fields)) { return event }
    }
    guard case .integer(let seq)? = fields["seq"] else { return nil }
    var threadId: ThreadId?
    if case .string(let id)? = fields["threadId"] { threadId = id }
    return EventFrame(
      seq: Int(seq), threadId: threadId, tseq: nil, at: 0,
      payload: .unknown(type, fields["payload"] ?? .null))
  }

  /// One part of a snapshot, and the name of the next one.
  static func snapshot(_ data: Data) throws -> (snapshot: Snapshot, next: String?) {
    let next = try JSONDecoder().decode(SnapshotNext.self, from: data).next
    if let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data) {
      return (snapshot, next)
    }
    var fields = try JSONDecoder().decode(JSONObject.self, from: data)
    if case .array(let cards)? = fields["cards"] {
      fields["cards"] = .array(
        cards.map { (decode($0) as CardRecord?) == nil ? unreadable($0) : $0 })
    }
    guard let snapshot: Snapshot = decode(.object(fields)) else { throw DaemonError.unreadable }
    return (snapshot, next)
  }

  /// The card with a kind that no version knows, so its body is kept as it is.
  private static func unreadable(_ card: JSONValue) -> JSONValue {
    guard case .object(var fields) = card, case .string(let kind)? = fields["kind"] else {
      return card
    }
    fields["kind"] = .string("unreadable:\(kind)")
    return .object(fields)
  }

  static func decode<T: Decodable>(_ value: JSONValue) -> T? {
    guard let data = try? JSONEncoder().encode(value) else { return nil }
    return try? JSONDecoder().decode(T.self, from: data)
  }
}

private struct SnapshotNext: Decodable { let next: String? }

extension Snapshot {
  /// Every part repeats the cursors and the inbox; the lists go on.
  mutating func join(_ part: Snapshot) {
    missed += part.missed
    threads += part.threads
    messages += part.messages
    bots += part.bots
    cards += part.cards
    state += part.state
  }
}

/// `StatePage` of a daemon that sends pages, and of one that does not.
struct RawStatePage: Decodable {
  let stateSeq: Int
  let entries: [OwnerStateEntry]
  let more: Bool?
}

/// `SyncPage` and `ThreadEventsPage` with events that are read one by one.
struct RawPage: Decodable {
  let epoch: Int?
  let events: [JSONValue]
  let next: Int?
  let more: Bool
  let nextExpectedAt: Millis?

  func read() throws -> [EventFrame] {
    try events.map {
      guard let event = Lenient.event($0) else { throw DaemonError.unreadable }
      return event
    }
  }
}
