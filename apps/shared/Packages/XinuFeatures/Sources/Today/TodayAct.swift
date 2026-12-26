import Foundation
import XinuCards
import XinuProtocol
import XinuStore

/// What the owner said to one row of the day, as it goes to the Mac.
struct TodayAct: Equatable {
  /// What it is about. A row and an answer that waits find each other by it, wherever the answer was given.
  enum Key: Hashable {
    /// Without a firing it is the reminder itself, which has not come yet.
    case reminder(route: String, firing: String?)
    case item(card: CardId, item: String)
    case like(String)
  }

  let key: Key
  /// How the row says it.
  let words: String
  /// The row has its answer, and stays only until the day is read again.
  let ends: Bool

  /// Nil for all else that can wait to be sent.
  init?(_ mutation: Mutation) {
    let word = { (name: String) -> String? in
      if case .string(let value)? = mutation.body[name] { value } else { nil }
    }
    let parts = mutation.route.split(whereSeparator: { " /".contains($0) }).map(String.init)
    switch (parts.first, parts.dropFirst().first, parts.last) {
    case ("POST", "reminders", "state") where parts.count == 5:
      guard let state = word("state").map(ReminderStateRequest.State.init(rawValue:)) else {
        return nil
      }
      key = .reminder(route: mutation.route, firing: word("firingId"))
      ends = state != .edit && state != .change
      switch state {
      case .done: words = "Done"
      case .snooze: words = Self.later(word("until"))
      case .edit, .change: words = "Changed"
      case .remove: words = "Removed"
      case .undo, .unknown: return nil
      }
    case ("POST", "cards", "answer") where parts.count == 4:
      guard case .object(let answer)? = mutation.body["answer"],
        case .string(let item)? = answer["item"], answer["action"] == .string("dismiss")
      else { return nil }
      (key, words, ends) = (.item(card: parts[2], item: item), "Dismissed", true)
    case ("POST", "attention", "less"):
      guard let item = word("itemId"), let wish = word("word") else { return nil }
      key = .like(item)
      words = wish == AttentionWord.more.rawValue ? "As before" : "Less like this"
      ends = false
    default: return nil
    }
  }

  private static func later(_ until: String?) -> String {
    switch until {
    case "10m": "In 10 minutes"
    case "1h": "In an hour"
    case "tomorrow": "Tomorrow"
    default: "Later"
    }
  }

  // MARK: Of a row

  /// One thing of a card is put away at once or not at all: in the outbox an answer that waits closes the whole card for
  /// the other things on it (`DigestModule`).
  static func canWait(_ action: TodayAction) -> Bool { action != .dismiss }

  static func mutation(_ action: TodayAction, on row: TodayRow) -> Mutation? {
    guard let on = row.on else { return nil }
    switch action {
    case .done: return reminder(.done, on)
    case ._1h: return reminder(.snooze, on, until: "1h")
    case .tomorrow: return reminder(.snooze, on, until: "tomorrow")
    case .dismiss:
      guard let card = on.cardId, let item = on.itemId else { return nil }
      return Mutation(
        kind: .answer, route: "POST /cards/\(card)/answer",
        body: ["answer": .object(["item": .string(item), "action": .string("dismiss")])],
        threadId: on.threadId, cardId: card)
    case .open, .unknown: return nil
    }
  }

  static func attention(_ word: AttentionWord, _ item: String) -> Mutation {
    Mutation(
      kind: .other, route: "POST /attention/less",
      body: ["itemId": .string(item), "word": .string(word.rawValue)])
  }

  private static func reminder(
    _ state: ReminderStateRequest.State, _ on: TodayPlace, until: String? = nil
  ) -> Mutation? {
    route(on).map {
      ReminderModule.said(
        state, until: until, route: $0, firing: on.firingId, thread: on.threadId, card: on.cardId)
    }
  }

  static func route(_ on: TodayPlace) -> String? {
    guard let bot = on.bot, let slug = on.slug else { return nil }
    return "POST /reminders/\(bot)/\(slug)/state"
  }

  /// What an answer to this row would be about.
  static func keys(of row: TodayRow) -> [Key] {
    guard let on = row.on else { return [] }
    var keys: [Key] = []
    if let route = route(on) { keys.append(.reminder(route: route, firing: on.firingId)) }
    if let card = on.cardId {
      if let item = on.itemId { keys.append(.item(card: card, item: item)) }
      keys.append(.like(card))
    }
    return keys
  }
}
