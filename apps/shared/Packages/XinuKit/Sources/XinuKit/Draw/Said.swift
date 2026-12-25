import Foundation
import XinuProtocol

/// What is known of a number by its unit.
enum Said {
  /// From here on nobody counts the digits, and no place has room for them.
  static let huge = 1e12

  /// An hour and more is not said in minutes: "4 h 15".
  static func isSpan(_ value: Double, _ unit: String?) -> Bool { unit == "min" && value >= 60 }

  /// Money is the unit of which one asks how far it came.
  static func isMoney(_ unit: String?) -> Bool {
    guard let unit, let first = unit.first else { return false }
    let code = unit.prefix(3)
    return "€$£¥".contains(first)
      || (code.count == 3 && code.allSatisfy { ("A"..."Z").contains($0) })
  }

  /// A value beside its unit, for units that stand close to the number.
  static func standsClose(_ unit: String) -> Bool {
    "%°×".contains(unit.prefix(1)) && !unit.isEmpty
  }
}

extension Value {
  /// The value alone, without its unit. Nil where there is nothing that can be shown.
  func words(unit: String? = nil, _ clock: Clock) -> String? {
    switch self {
    case .number(let number): clock.number(number, unit: unit)
    case .text(let text): Written.ofBot(text, in: clock.locale)
    case .worked(let worked): worked.words(unit: unit, clock)
    case .unknown: nil
    }
  }

  /// The value with its unit, and what it does not hold: "940 EUR · 1 cost not known". A part never passes for whole,
  /// so `bare` is only for a place that says the rest itself.
  func amount(unit: String? = nil, _ clock: Clock, in view: KitView? = nil) -> String? {
    [bare(unit: unit, clock), notKnown(in: view)].compactMap(\.self).nonEmpty?
      .joined(separator: " · ")
  }

  /// The value with its unit alone, as it stands at the end of a row.
  func bare(unit: String? = nil, _ clock: Clock) -> String? {
    // "26% of it", "2 of 5 done"
    if case .worked(let worked) = self, [.share, .progress].contains(worked.rule) {
      guard case .number(let number) = worked.result else { return nil }
      // Parts of a whole are seen beside each other: a tenth of a percent only makes them longer.
      if worked.rule == .share, number >= 10 {
        return [clock.amount(number.rounded(), unit: "%"), worked.unit].compactMap(\.self)
          .filter { $0 != "%" }.joined(separator: " ")
      }
      return Rules.say(self, unit: unit ?? "", clock.hand)
    }
    if case .worked(let worked) = self, let days = worked.days(clock) {
      return [days.number, days.unit].compactMap(\.self).joined(separator: " ")
    }
    if let number { return clock.amount(number, unit: ownUnit ?? unit) }
    return words(unit: unit, clock)
  }

  /// "1 cost not known": how many rows the number does not hold. The view knows the names of its columns.
  func notKnown(in view: KitView?) -> String? {
    guard case .worked(let worked) = self, let missing = worked.missing, missing > 0
    else { return nil }
    return KitWords.notKnown(missing, Rules.missed(in: worked, view))
  }

  var number: Double? {
    switch self {
    case .number(let number): number
    case .worked(let worked):
      if case .number(let number) = worked.result { number } else { nil }
    case .text, .unknown: nil
    }
  }

  var ownUnit: String? { if case .worked(let worked) = self { worked.unit } else { nil } }

  /// Which way a change goes. A text says it by its first letter.
  var goesDown: Bool {
    if let number { return number < 0 }
    guard case .text(let text) = self else { return false }
    return text.hasPrefix("\u{2212}") || text.hasPrefix("-")
  }
}

extension Worked {
  /// "12" and "days", "Today", "3" and "days ago". Words of the bot, such as "days to go", stand while there are some.
  func days(_ clock: Clock) -> (number: String, unit: String?)? {
    guard rule == .until, case .number(let left) = result else { return nil }
    let count = Rules.whole(abs(left))
    if count == 0 { return (KitWords.today, nil) }
    let unit =
      left < 0
      ? KitWords.daysAgo(count) : count == 1 ? KitWords.dayUnit(1) : unit ?? KitWords.dayUnit(count)
    return (clock.number(Double(count)), unit)
  }

  func words(unit: String?, _ clock: Clock) -> String? {
    switch result {
    case .number(let number): clock.number(number, unit: self.unit ?? unit)
    case .text(let text):
      {
        let stamp = clock.stamp(text)
        return stamp.date == nil && stamp.minute == nil ? text : clock.short(stamp)
      }()
    case .flag(let flag): flag ? KitWords.yes : KitWords.no
    case .unknown, nil: nil
    }
  }
}

extension String {
  /// As the beginning of a line: "Direct", "Leave by 15:05".
  var begun: String { prefix(1).uppercased() + dropFirst() }
}

extension JSONValue {
  /// A cell in words. Numbers are not among them: they need their unit.
  var said: String? { flag.map { $0 ? KitWords.yes : KitWords.no } ?? text }
}
