import Foundation
import XinuCards
import XinuProtocol

/// The words of the day. The rows bring their own.
enum TodayWords {
  /// "15:30", "Tomorrow, 9:00", "Friday, 9:00", and the date when it is further away or was earlier. Of a whole day the day
  /// alone, as no source has named an hour.
  static func time(_ at: Millis, isWholeDay: Bool = false, now: Date) -> String {
    let date = Date(millis: at)
    let calendar = Calendar.current
    let days =
      calendar.dateComponents(
        [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)
      ).day ?? 0
    if isWholeDay {
      return switch days {
      case 0: "Today"
      case 1: "Tomorrow"
      case 2..<7: date.formatted(.dateTime.weekday(.wide))
      default: date.formatted(.dateTime.day().month(.abbreviated))
      }
    }
    let hour = date.formatted(date: .omitted, time: .shortened)
    switch days {
    case ..<0: return Words.when(date, now: now)
    case 0: return hour
    case 1: return "Tomorrow, \(hour)"
    case 2..<7: return "\(date.formatted(.dateTime.weekday(.wide))), \(hour)"
    default: return Words.moment(date, now: now)
    }
  }

  static func time(of row: TodayRow, now: Date) -> String? {
    row.at.map { time($0, isWholeDay: row.wholeDay == true, now: now) }
  }

  /// The one line that stands beside the bots.
  static func line(_ today: Today, now: Date) -> String {
    let rows = { (names: [TodayPart.Name]) in
      today.parts.filter { names.contains($0.name) }.flatMap(\.rows)
    }
    if let first = rows([.now, .due]).first {
      return said(first, now: now)
    }
    let ready = rows([.people, .prepared, .space]).count
    if ready > 0 { return ready == 1 ? "One thing for you" : "\(ready) things for you" }
    if let next = today.next { return "Next: \(said(next, now: now))" }
    return today.quiet ? "Nothing needs you" : "Something needs you"
  }

  private static func said(_ row: TodayRow, now: Date) -> String {
    [row.title, time(of: row, now: now)].compactMap(\.self).joined(separator: " · ")
  }

  /// Nil: a part that says enough with its one line, or that this version does not know.
  static func heading(_ part: TodayPart) -> String? {
    switch part.name {
    case .now: "Now and next"
    case .due: "Due today"
    case .coming: "Coming"
    case .people: "People"
    case .prepared: "Ready for you"
    case .space: part.space.map(Words.space)
    case .needsYou, .done, .heldBack, .unknown: nil
    }
  }

  /// The row says it itself where one word does not fit all: a bill is "Paid", and a parcel "is here".
  static func name(_ action: TodayAction, of row: TodayRow) -> String? {
    if let place = row.actions.firstIndex(of: action), let says = row.says,
      says.indices.contains(place), !says[place].isEmpty, name(action) != nil
    {
      return says[place]
    }
    return name(action)
  }
  private static func name(_ action: TodayAction) -> String? {
    switch action {
    case .done: "Done"
    case ._1h: "In an hour"
    case .tomorrow: "Tomorrow"
    case .dismiss: "Dismiss"
    case .draft: "Draft it"
    case .remind: "Remind me"
    case .hold: "Hold time for it"
    case .undo: "Undo"
    // A tap on the row does it.
    case .open, .unknown: nil
    }
  }

  static func did(_ action: TodayAction, _ row: TodayRow) -> String {
    switch action {
    case ._1h: "“\(row.title)” comes again in an hour."
    case .tomorrow: "“\(row.title)” comes again tomorrow."
    case .dismiss: "“\(row.title)” is dismissed."
    case .draft:
      "A draft is being written in a talk of its own. Nothing is sent before you send it."
    case .remind: "You will be reminded: “\(row.title)”."
    case .hold: "Two free hours are held in your calendar."
    case .undo: "“\(row.title)” is taken back."
    default: "“\(row.title)” is done."
    }
  }

  static func symbol(_ kind: String) -> String {
    switch kind {
    case "inbox": "tray"
    case "reminder": "bell"
    case "done": "checkmark"
    case "held_back": "moon"
    default:
      if case let noticed = NoticedKind(rawValue: kind), NoticedKind.known.contains(noticed) {
        FindModule.symbol(noticed)
      } else {
        "doc.text"
      }
    }
  }

  /// How old what is shown is, while the Mac cannot be asked.
  static func age(_ today: Today, holdsReminders: Bool, now: Date) -> String {
    let when = Words.at(Date(millis: today.asOf), now: now)
    let age = "Your Mac cannot be reached. This is how the day stood \(when)."
    return holdsReminders ? "\(age) Your reminders still come." : age
  }

  static func reason(_ reason: HeldBackRow.Reason) -> String {
    switch reason {
    case .quietHours: "Came while it was quiet"
    case .budget: "Came after the last notification of the day"
    case .bundled: "Went into the morning card"
    case .youSaidLess: "You wanted to hear less of it"
    case .learnedLess: "You hardly ever use this kind"
    case .firstDays: "In the first days you hear little"
    case .unknown: "Made no sound"
    }
  }
}
