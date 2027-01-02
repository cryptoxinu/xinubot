import Foundation
import Synchronization
import XinuProtocol

/// The last step before a number is seen or spoken. The host and both apps work out and compare numbers in one shared
/// form, "1,284.30 EUR"; here it becomes that of the region of the device: "1.284,30 EUR", "12 €", "12,84,300".
enum Written {
  /// The parts of a number in the shared form.
  private struct Parts: Sendable {
    let sign: String
    let minus: String
    let number: Decimal
    let decimals: Int
    let rest: String
  }

  // A pattern takes longer to make than to use, and a table has hundreds of cells. A pattern may not be shared between
  // threads, so each stands behind a lock.
  private static let number = Mutex(
    /([€$£¥₹]?)([−+\-]?)([€$£¥₹]?)([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?(.*)/)
  private static let sumOrShare = Mutex(
    /[€$£¥₹][−+\-]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?|[−+\-]?[€$£¥₹]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?(?: ?[A-Z]{3}|%)/
  )

  private static func parts(_ shared: String) -> Parts? {
    number.withLock { form in
      guard let found = shared.wholeMatch(of: form),
        let number = Decimal(
          string: "\(found.4.filter { $0 != "," })\(found.5.map { ".\($0)" } ?? "")",
          locale: Locale(identifier: "en_US_POSIX"))
      else { return nil }
      return Parts(
        sign: String(found.1.isEmpty ? found.3 : found.1), minus: String(found.2), number: number,
        decimals: found.5?.count ?? 0, rest: String(found.6))
    }
  }

  /// A number in the shared form, with the unit that the shared rules put beside it. All else is left as it is.
  static func written(_ shared: String, in locale: Locale) -> String {
    let habits = habits(locale)
    guard !habits.isShared, let parts = parts(shared) else { return shared }
    let digits = parts.number.formatted(
      .number.locale(locale).precision(.fractionLength(parts.decimals)))
    let (minus, sign) = (parts.minus, parts.sign)
    if !sign.isEmpty {
      return habits.signIsBefore ? "\(minus)\(sign)\(digits)" : "\(minus)\(digits)\u{a0}\(sign)"
    }
    if parts.rest == "%", habits.hasGapBeforePercent { return "\(minus)\(digits)\u{a0}%" }
    return "\(minus)\(digits)\(parts.rest)"
  }

  /// What a bot wrote as words is a number only where nothing else can be meant: a whole sum of money or a share, in
  /// the shared form. "12.500 EUR" is one thing in one country and another in the next, so it stays.
  static func ofBot(_ text: String, in locale: Locale) -> String {
    if habits(locale).isShared { return text }
    let isNumber = sumOrShare.withLock { text.wholeMatch(of: $0) != nil }
    return isNumber ? written(text, in: locale) : text
  }

  /// What a region does otherwise than the shared form.
  private struct Habits {
    let isShared: Bool
    let signIsBefore: Bool
    let hasGapBeforePercent: Bool

    init(_ locale: Locale) {
      let money = Decimal(1).formatted(
        .currency(code: "EUR").locale(locale).precision(.fractionLength(0)))
      let share = Decimal(1).formatted(.percent.locale(locale))
      signIsBefore = money.first.map { !$0.isNumber } ?? true
      hasGapBeforePercent = share.last == "%" && share.dropLast().last?.isWhitespace == true
      let grouped = ["1,234", "1,234,567.5"]
      let own = [Decimal(1234), Decimal(sign: .plus, exponent: -1, significand: 12_345_675)]
        .map { $0.formatted(.number.locale(locale)) }
      isShared = own == grouped && signIsBefore && !hasGapBeforePercent
    }
  }

  private static let known = Mutex<[String: Habits]>([:])

  private static func habits(_ locale: Locale) -> Habits {
    known.withLock { known in
      if let found = known[locale.identifier] { return found }
      let habits = Habits(locale)
      known[locale.identifier] = habits
      return habits
    }
  }
}

/// How the sentences of the shared rules are written on this device.
struct Hand: Sendable {
  var number: @Sendable (String) -> String
  var time: @Sendable (String) -> String

  /// As the host writes them.
  static let shared = Hand(number: { $0 }, time: { $0 })
}

extension Clock {
  /// Numbers and times inside a line of code: "3 more, from 240 to 301 EUR".
  var hand: Hand {
    let clock = self
    return Hand(
      number: { Written.written($0, in: clock.locale) },
      time: { text in Moment(text)?.minute.map(clock.time) ?? text })
  }

  func number(_ value: Double, unit: String? = nil, decimals: Int? = nil) -> String {
    if abs(value) >= Said.huge { return short(value) }
    return Written.written(
      Rules.sayNumber(value, unit: unit ?? "", decimals: decimals), in: locale)
  }

  /// With its unit: "26%", "10,412.60 EUR", "€12".
  func amount(_ value: Double, unit: String?, decimals: Int? = nil) -> String {
    if abs(value) >= Said.huge {
      return [short(value), unit].compactMap(\.self).joined(separator: " ")
    }
    if Said.isSpan(value, unit) { return Rules.saySpan(value) }
    return Written.written(
      Rules.sayAmount(value, unit: unit ?? "", decimals: decimals), in: locale)
  }

  /// "2.5M"
  func short(_ value: Double) -> String {
    value.formatted(
      .number.locale(locale).notation(.compactName).precision(.fractionLength(0...1)))
  }

  /// 0.041 is "+4.1%".
  func change(_ share: Double) -> String {
    let value = (share * 1000).rounded() / 10
    return (value > 0 ? "+" : "") + amount(value, unit: "%")
  }

  /// "a, b and c"
  func list(_ words: [String]) -> String { words.formatted(.list(type: .and).locale(locale)) }

  /// The same place and language at another moment.
  func at(_ date: Date) -> Clock {
    Clock(now: date, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
  }
}
