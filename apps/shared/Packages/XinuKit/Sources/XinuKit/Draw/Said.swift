import Foundation
import XinuProtocol

/// How a number of a view is written. The host writes numbers into sentences by the same rules.
enum Said {
  static func number(_ value: Double, unit: String? = nil, decimals: Int? = nil) -> String {
    if abs(value) >= huge { return short(value) }
    return Rules.sayNumber(value, unit: unit ?? "", decimals: decimals)
  }

  /// From here on nobody counts the digits, and no place has room for them.
  private static let huge = 1e12

  /// "2.5M"
  static func short(_ value: Double) -> String {
    value.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)))
  }

  /// With its unit: "26%", "10,412.60 EUR", "€12".
  static func amount(_ value: Double, unit: String?, decimals: Int? = nil) -> String {
    if abs(value) >= huge { return [short(value), unit].compactMap(\.self).joined(separator: " ") }
    if isSpan(value, unit) { return Rules.saySpan(value) }
    return Rules.sayAmount(value, unit: unit ?? "", decimals: decimals)
  }

  /// An hour and more is not said in minutes: "4 h 15".
  static func isSpan(_ value: Double, _ unit: String?) -> Bool { unit == "min" && value >= 60 }

  /// Money is the unit of which one asks how far it came.
  static func isMoney(_ unit: String?) -> Bool {
    unit?.firstMatch(of: /^(?:[€$£¥]|[A-Z]{3})/) != nil
  }

  /// A value beside its unit, for units that stand close to the number.
  static func standsClose(_ unit: String) -> Bool {
    "%°×".contains(unit.prefix(1)) && !unit.isEmpty
  }

  /// 0.041 is "+4.1%".
  static func change(_ share: Double) -> String {
    let value = (share * 1000).rounded() / 10
    return (value > 0 ? "+" : "") + amount(value, unit: "%")
  }
}

extension Value {
  /// The value alone, without its unit. Nil where there is nothing that can be shown.
  func words(unit: String? = nil, _ clock: Clock) -> String? {
    switch self {
    case .number(let number): Said.number(number, unit: unit)
    case .text(let text): text
    case .worked(let worked): worked.words(unit: unit, clock)
    case .unknown: nil
    }
  }

  /// The value with its unit, as it stands at the end of a row.
  func amount(unit: String? = nil, _ clock: Clock) -> String? {
    // "26% of it", "2 of 5 done"
    if case .worked(let worked) = self, [.share, .progress].contains(worked.rule) {
      guard case .number(let number) = worked.result else { return nil }
      // Parts of a whole are seen beside each other: a tenth of a percent only makes them longer.
      if worked.rule == .share, number >= 10 {
        return [Said.amount(number.rounded(), unit: "%"), worked.unit].compactMap(\.self)
          .filter { $0 != "%" }.joined(separator: " ")
      }
      return Rules.say(self, unit: unit ?? "")
    }
    if let number { return Said.amount(number, unit: ownUnit ?? unit) }
    return words(unit: unit, clock)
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
  func words(unit: String?, _ clock: Clock) -> String? {
    switch result {
    case .number(let number): Said.number(number, unit: self.unit ?? unit)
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
