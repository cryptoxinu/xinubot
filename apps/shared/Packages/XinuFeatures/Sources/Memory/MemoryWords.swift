import Foundation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the app says about a thing that the bots know.
enum MemoryWords {
  /// "Allergic to", or "Mara, allergic to" for somebody else. Nil for a sentence that is kept as it was written.
  static func about(_ thing: KnownThing) -> String? {
    let isSentence = thing.predicate == "said"
    if thing.isOwners { return isSentence ? nil : first(thing.predicate) }
    return isSentence ? first(thing.subject) : "\(first(thing.subject)), \(thing.predicate)"
  }

  /// What the owner should know before they trust it.
  static func marks(_ thing: KnownThing, now: Date) -> [String] {
    var marks: [String] = []
    if thing.isForgotten { marks.append("Forgotten") }
    if thing.isOver {
      marks.append(
        thing.until.map { "No longer true since \(date($0, now: now))" } ?? "No longer true")
    }
    if thing.unsure { marks.append("Not sure") }
    if thing.sensitive { marks.append("Sensitive") }
    if thing.origin == .untrusted { marks.append("From text you did not write") }
    return marks
  }

  static func origin(_ thing: KnownThing) -> String {
    switch thing.origin {
    case .owner: thing.source.hasPrefix("op:") ? "You wrote it here" : "You said it"
    case .agent: "A bot noted it"
    case .untrusted: "Text that you did not write"
    case .imported: "Brought over from another app"
    case .system: "Xinu Bot"
    case .unknown: "Not known"
    }
  }

  static func reach(_ thing: KnownThing, name: (Slug) -> String) -> String {
    switch thing.reach {
    case .everywhere: "every bot"
    case .space(let only?): only.isEmpty ? "no bot" : "only \(list(only.map(name)))"
    case .space(nil): "every bot here"
    case .bot(let bot): "only \(name(bot))"
    case .talk: "only one talk"
    }
  }

  static func added(_ what: AddedThing) -> String {
    switch what {
    case .applied: "It is kept."
    case .duplicate: "That is known already."
    case .queued: "It waits for your yes in “Needs you”."
    }
  }

  /// "Today", "Yesterday", then the month.
  static func group(_ at: Millis, now: Date, _ calendar: Calendar = .current) -> String {
    let date = Date(millis: at)
    if calendar.isDate(date, inSameDayAs: now) { return "Today" }
    if let before = calendar.date(byAdding: .day, value: -1, to: now),
      calendar.isDate(date, inSameDayAs: before)
    {
      return "Yesterday"
    }
    let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
    let month = Date.FormatStyle.dateTime.month(.wide)
    return first(date.formatted(isThisYear ? month : month.year()))
  }

  static func date(_ at: Millis, now: Date, _ calendar: Calendar = .current) -> String {
    let date = Date(millis: at)
    let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
    let day = Date.FormatStyle.dateTime.day().month(.wide)
    return date.formatted(isThisYear ? day : day.year())
  }

  static let outOfReach =
    "Your Mac cannot be reached. What your bots know is kept there and not on this \(Compat.deviceWord)."
  static let stays = "Your Mac cannot be reached, so nothing can be changed right now."
  static let nothing = "Nothing is known yet"
  static let howItComes =
    "What you tell your bots about yourself, your plans and the people around you appears here."

  static func list(_ names: [String]) -> String { names.formatted(.list(type: .and)) }

  private static func first(_ words: String) -> String {
    words.prefix(1).uppercased() + words.dropFirst()
  }
}
