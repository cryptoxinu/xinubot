import Foundation
import XinuProtocol

/// What the owner writes for one value, read by the type of its field. Nothing is guessed: an amount without a currency
/// is none, and a number that can be read in two ways is asked for again.
enum TrackerEntry {
  enum Read: Equatable, Sendable {
    /// `.null` empties the field.
    case value(JSONValue)
    case problem(String)
  }

  private static let mostText = 10_000
  private static let mostAddress = 2_048
  /// What a number of the daemon can hold without losing a digit.
  private static let mostWhole: Int64 = 9_007_199_254_740_991
  /// So many digits can be reckoned with here without rounding any of them.
  private static let mostDigits = 30

  /// What stands in the entry at first. It is read back as the same value.
  static func text(_ value: JSONValue?, _ field: TrackerField, locale: Locale = .current)
    -> String
  {
    guard let value, value != .null else { return "" }
    switch field.type {
    case .number: return written(TrackerOrder.plain(value), locale)
    case .money:
      guard let money = TrackerMoney(value) else { return "" }
      return written(money.plain, locale)
    default:
      if case .string(let text) = value { return text }
      return ""
    }
  }

  private static func written(_ plain: String, _ locale: Locale) -> String {
    plain.replacing(".", with: locale.decimalSeparator ?? ".")
  }

  static func read(
    _ text: String, _ field: TrackerField, was: JSONValue? = nil, locale: Locale = .current
  ) -> Read {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .value(.null) }
    switch field.type {
    case .number: return number(trimmed, locale)
    case .money: return money(trimmed, was: TrackerMoney(was)?.currency, locale)
    case .url: return address(trimmed)
    default:
      return text.utf16.count > mostText
        ? .problem(String(localized: "This is too long.")) : .value(.string(text))
    }
  }

  /// A number is kept as it was written, or it is asked for again. It is never another one in silence.
  private static func number(_ text: String, _ locale: Locale) -> Read {
    guard let digits = digits(text, locale) else { return .problem(wrongNumber(locale)) }
    guard let said = exact(digits), said.magnitude <= Decimal(mostWhole) else {
      return .problem(String(localized: "This number is too large."))
    }
    if let whole = whole(said) { return .value(.integer(whole)) }
    guard let number = Double(digits), exact(String(number)) == said else {
      return .problem(String(localized: "This number has more digits than can be kept."))
    }
    return .value(.number(number))
  }

  /// Nil: it has a part behind the point.
  private static func whole(_ number: Decimal) -> Int64? {
    var (number, whole) = (number, Decimal())
    NSDecimalRound(&whole, &number, 0, .plain)
    return whole == number ? Int64(NSDecimalNumber(decimal: whole).stringValue) : nil
  }

  /// Nil: it has more digits than can be reckoned with.
  private static func exact(_ digits: String) -> Decimal? {
    guard digits.count(where: \.isNumber) <= mostDigits else { return nil }
    return Decimal(string: digits, locale: Locale(identifier: "en_US_POSIX"))
  }

  private static func money(_ text: String, was: String?, _ locale: Locale) -> Read {
    guard let found = text.wholeMatch(of: /(?:([A-Za-z]{3})\s*)?([^A-Za-z]+?)(?:\s*([A-Za-z]{3}))?/)
    else { return .problem(wrongMoney(locale)) }
    let said = [found.1, found.3].compactMap(\.self).map { $0.uppercased() }
    guard said.count < 2, let currency = said.first ?? was, TrackerMoney.isCurrency(currency)
    else { return .problem(wrongMoney(locale)) }
    guard let digits = digits(String(found.2), locale),
      let amount = exact(digits)
    else { return .problem(wrongMoney(locale)) }
    let places = TrackerMoney.digits(of: currency)
    let minor = amount * pow(Decimal(10), places)
    guard minor.magnitude <= Decimal(mostWhole) else {
      return .problem(String(localized: "This amount is too large."))
    }
    guard let kept = whole(minor) else {
      return .problem(
        places == 0
          ? String(localized: "\(currency) has no smaller unit. Write a whole number.")
          : String(localized: "\(currency) has \(places) digits after the point."))
    }
    return .value(TrackerMoney(minor: kept, currency: currency).value)
  }

  private static func address(_ text: String) -> Read {
    guard text.utf16.count <= mostAddress, let url = URL(string: text),
      ["http", "https"].contains(url.scheme?.lowercased()), url.host()?.isEmpty == false,
      url.user() == nil, url.password() == nil
    else {
      return .problem(String(localized: "Write an address that begins with https://."))
    }
    return .value(.string(text))
  }

  /// "-1234.5" from what the owner writes in their own way: "-1,234.5" here is "-1.234,5" there.
  private static func digits(_ text: String, _ locale: Locale) -> String? {
    let point = locale.decimalSeparator ?? "."
    let between = locale.groupingSeparator ?? ","
    var text = text.trimmingCharacters(in: .whitespaces).replacing("\u{2212}", with: "-")
    for space in ["\u{A0}", "\u{202F}"] { text = text.replacing(space, with: " ") }
    let isMinus = text.hasPrefix("-")
    if isMinus { text.removeFirst() }
    let parts = text.components(separatedBy: point)
    guard (1...2).contains(parts.count), parts.allSatisfy({ !$0.isEmpty }) else { return nil }
    let sign = between.allSatisfy(\.isWhitespace) ? " " : between
    let groups = parts[0].components(separatedBy: sign)
    let isGrouped =
      groups.count == 1
      || ((1...3).contains(groups[0].count) && groups.dropFirst().allSatisfy { $0.count == 3 })
    let whole = groups.joined()
    let isPlain = (whole + parts.dropFirst().joined()).utf8.allSatisfy { (48...57).contains($0) }
    guard isGrouped, isPlain else { return nil }
    let rest = parts.count == 2 ? ".\(parts[1])" : ""
    return "\(isMinus ? "-" : "")\(whole)\(rest)"
  }

  private static func wrongNumber(_ locale: Locale) -> String {
    String(localized: "Write a number, such as \(written("12.5", locale)).")
  }
  private static func wrongMoney(_ locale: Locale) -> String {
    String(localized: "Write an amount with its currency, such as \(written("12.50 EUR", locale)).")
  }
}
