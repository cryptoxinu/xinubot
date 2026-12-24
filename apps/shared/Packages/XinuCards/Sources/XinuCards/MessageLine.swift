import Foundation
import XinuProtocol
import XinuStore

/// The quiet line under a message, such as "Noted" with its Undo. The event that made it says all of it (R-388).
public struct MessageLine: Sendable, Equatable {
  public let words: String
  /// What takes it back, through the outbox.
  public let undo: Mutation?
  /// What a tap on the words opens.
  public let opens: SurfaceRoute?

  public init(_ words: String, undo: Mutation? = nil, opens: SurfaceRoute? = nil) {
    self.words = words
    self.undo = undo
    self.opens = opens
  }
}

/// One type of event that puts a line under the message it names in `messageId`.
public protocol MessageLineKind {
  /// As on the wire.
  static var event: String { get }
  /// Nil when the message has no line of this kind, as after an undo. The last event of a message counts.
  static func line(_ payload: JSONObject) -> MessageLine?
}

extension Catalog {
  /// The lines of each message, in the order in which their first events came.
  public func lines(_ events: [EventFrame]) -> [MessageId: [MessageLine]] {
    var order: [MessageId: [String]] = [:]
    var last: [MessageId: [String: MessageLine]] = [:]
    for event in events {
      guard let make = lineKinds[event.type], let payload = event.fields,
        case .string(let message)? = payload["messageId"]
      else { continue }
      if order[message]?.contains(event.type) != true {
        order[message, default: []].append(event.type)
      }
      last[message, default: [:]][event.type] = make(payload)
    }
    return order.reduce(into: [:]) { lines, entry in
      let found = entry.value.compactMap { last[entry.key]?[$0] }
      if !found.isEmpty { lines[entry.key] = found }
    }
  }
}

extension EventFrame {
  /// The payload as it was on the wire, also of a type that this version has no Swift type for.
  fileprivate var fields: JSONObject? {
    guard let data = try? JSONEncoder().encode(self),
      case .object(let frame)? = try? JSONDecoder().decode(JSONValue.self, from: data),
      case .object(let payload)? = frame["payload"]
    else { return nil }
    return payload
  }
}
