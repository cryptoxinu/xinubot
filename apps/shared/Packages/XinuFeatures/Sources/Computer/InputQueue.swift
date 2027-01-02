import Foundation
import XinuProtocol

/// What the owner does on a computer, on its way there: numbered within a take, each event once and in order, and kept
/// until the Mac has said that it was carried out (rules 27 and 28 of L54).
struct InputQueue {
  private struct Waiting {
    let frame: Int
    var event: InputEvent
  }

  private var waiting: [Waiting] = []
  private var underway: [(seq: Int, frame: Int, events: [InputEvent])] = []
  private var seq = 0

  /// Enough for a slow line, and few enough that nothing runs on long after the finger has stopped.
  static let most = 4
  static let largest = 200
  static let longestText = 4000

  var isEmpty: Bool { waiting.isEmpty && underway.isEmpty }

  /// A new take begins with number 1.
  mutating func begin() { self = InputQueue() }

  /// Of many moves in a row only the last one counts, and scrolling adds up.
  mutating func add(_ events: [InputEvent], on frame: Int) {
    for event in events {
      if let last = waiting.last, let one = Self.joined(last, event, on: frame) {
        waiting[waiting.count - 1] = one
      } else {
        for part in Self.parts(event) { waiting.append(Waiting(frame: frame, event: part)) }
      }
    }
  }

  private static func joined(_ last: Waiting, _ event: InputEvent, on frame: Int) -> Waiting? {
    switch (last.event, event) {
    case (.pointer(let old), .pointer(let new)) where old.phase == .move && new.phase == .move:
      return Waiting(frame: frame, event: event)
    case (.scroll(let old), .scroll(var new)) where last.frame == frame:
      new.dx += old.dx
      new.dy += old.dy
      return Waiting(frame: frame, event: .scroll(new))
    case (.text(let old), .text(let new))
    where old.text.utf16.count + new.text.utf16.count <= longestText:
      return Waiting(frame: frame, event: .text(InputText(text: old.text + new.text)))
    default: return nil
    }
  }

  private static func parts(_ event: InputEvent) -> [InputEvent] {
    guard case .text(let whole) = event, whole.text.utf16.count > longestText else {
      return [event]
    }
    var parts = [""]
    for sign in whole.text {
      if parts[parts.count - 1].utf16.count + sign.utf16.count > longestText { parts.append("") }
      parts[parts.count - 1].append(sign)
    }
    return parts.map { .text(InputText(text: $0)) }
  }

  /// The next ones to send, as far as there is room on the way.
  mutating func next(gen: Int, takeId: String) -> [InputBatch] {
    var batches: [InputBatch] = []
    while underway.count < Self.most, let first = waiting.first {
      let events = waiting.prefix(Self.largest).prefix { $0.frame == first.frame }.map(\.event)
      waiting.removeFirst(events.count)
      seq += 1
      underway.append((seq, first.frame, events))
      batches.append(
        InputBatch(gen: gen, takeId: takeId, seq: seq, frame: first.frame, events: events))
    }
    return batches
  }

  /// Every number up to `applied` has its answer.
  mutating func answered(_ applied: Int) { underway.removeAll { $0.seq <= applied } }

  /// After a lost line: what the Mac never saw, once more, under the number that holds now.
  func again(gen: Int, takeId: String) -> [InputBatch] {
    underway.map {
      InputBatch(gen: gen, takeId: takeId, seq: $0.seq, frame: $0.frame, events: $0.events)
    }
  }
}
