import Foundation
import XinuCards
import XinuProtocol
import XinuStore

/// What the app says about the things a bot can do. No screen of them has a word of its own that is not here.
enum TaskWords {
  static func title(_ bot: String) -> String { "What \(bot) can do" }
  static let taught = "You taught it"
  static let pickedUp = "It picked up"
  static let learnt = "What it learned"
  static func teach(_ bot: String) -> String { "Teach \(bot) something" }
  static func tell(_ bot: String) -> String { "Tell \(bot) what to change" }
  /// Above the field while a task is being changed, and as the first words of what is sent.
  static func changes(_ title: String) -> String { "Change \(title)" }
  static let earlier = "Earlier"
  static let remove = "Remove"
  static let gives = "You give me"
  static func nothing(_ bot: String) -> String { "\(bot) has learnt nothing yet" }
  static let howTo =
    "Say how you do something, such as “When I ask for a table, look at Tablefinch first”. From then on a few words are enough."

  static func used(_ times: Int) -> String {
    switch times {
    case ...0: "Not used yet"
    case 1: "Used once"
    case 2: "Used twice"
    default: "Used \(times) times"
    }
  }

  /// "today", "yesterday", "on Monday", "on 3 May".
  static func day(_ at: Millis, now: Date, _ calendar: Calendar = .current) -> String {
    let date = Date(millis: at)
    if calendar.isDate(date, inSameDayAs: now) { return "today" }
    let days =
      calendar.dateComponents(
        [.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)
      ).day ?? 0
    if days == 1 { return "yesterday" }
    if (2...6).contains(days) { return "on \(date.formatted(.dateTime.weekday(.wide)))" }
    let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
    let day = Date.FormatStyle.dateTime.day().month(.wide)
    return "on \(date.formatted(isThisYear ? day : day.year()))"
  }

  /// "You taught Atlas this on Monday. Used twice."
  static func origin(_ note: TaskNote, bot: String, now: Date) -> String {
    let when = day(note.learntAt, now: now)
    let from =
      note.madeBy == .owner ? "You taught \(bot) this \(when)." : "\(bot) picked this up \(when)."
    return "\(from) \(used(note.used))."
  }

  /// "New, read in handbook.example/rope on Monday. All bots have it."
  static func learnt(_ row: LearntRow, now: Date) -> String {
    let what =
      switch row.what {
      case .new: "New"
      case .changed: "Changed"
      case .gone: "Let go"
      case .back: "Brought back"
      case .unknown: "Changed"
      }
    let way: String? =
      switch row.way {
      // What it let go was not learned from anywhere.
      case _ where row.what == .gone: nil
      case .told: "you told it"
      case .read: row.from.map { "read in \($0)" } ?? "read in a text from outside"
      case .noticed: "noticed at work"
      case .unknown: nil
      }
    let first = [what, way].compactMap(\.self).joined(separator: ", ")
    let shared = row.shared == true ? " All bots have it." : ""
    return "\(first) \(day(row.at, now: now)).\(shared)"
  }

  static func added(_ at: Millis, now: Date) -> String { "Added \(day(at, now: now))" }

  /// The line under the answer that taught. Nil where the answer has said all there is.
  static func receipt(_ receipt: ReceiptBlock) -> String? {
    let name = receipt.title
    return switch receipt.change {
    // The words over it have said all: only "Undo" stands there.
    case .learnt, .replaced, .offered, .keptOwn: ""
    case .changed: name.map { "\($0) changed" } ?? "Changed"
    case .pickedUp: name.map { "Picked up as \($0)" } ?? "Picked up"
    case .removed: name.map { "\($0) removed" } ?? "Removed"
    case .rule: "Rule changed"
    case .undone, .unknown: nil
    }
  }

  /// What the tap under the line does: "Undo", "Use this one" where other people's words gave a value, or "Apply there
  /// too" where single bots keep a rule of their own.
  static func act(_ receipt: ReceiptBlock, bot: Slug) -> Mutation? {
    if receipt.change == .replaced {
      return ofValue(receipt, "put-back", ["valueOnly": .bool(true)])
    }
    if receipt.change == .offered { return ofValue(receipt, "use") }
    guard let version = receipt.version else { return nil }
    if receipt.change == .keptOwn {
      guard let message = receipt.messageId else { return nil }
      return Mutation(
        kind: .other, route: "POST /rules/\(bot)/apply",
        body: ["version": .string(version), "messageId": .string(message)])
    }
    let route = receipt.task.map { "POST /tasks/\(bot)/\($0)/undo" } ?? "POST /rules/\(bot)/undo"
    return Mutation(kind: .other, route: route, body: ["version": .string(version)])
  }

  /// Of a thing in the vault, by the message or the card that gave the value. The message itself stays as it is.
  private static func ofValue(
    _ receipt: ReceiptBlock, _ act: String, _ more: JSONObject = [:]
  ) -> Mutation? {
    guard let item = receipt.item else { return nil }
    let source: [String: JSONValue]
    if let message = receipt.messageId {
      source = ["messageId": .string(message)]
    } else if let card = receipt.cardId {
      source = ["cardId": .string(card)]
    } else {
      return nil
    }
    return Mutation(
      kind: .other, route: "POST /vault/items/\(item)/\(act)", body: source.merging(more) { $1 })
  }
}
