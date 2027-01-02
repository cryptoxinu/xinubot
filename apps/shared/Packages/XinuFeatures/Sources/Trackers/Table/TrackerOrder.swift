import Foundation
import XinuProtocol

/// The order of the rows of a tracker, by the rules of the daemon (`daemon/src/trackers/query.ts`), so that a table is
/// sorted alike with the Mac and without it.
enum TrackerOrder {
  /// What one value is compared by. It is worked out once for each row.
  enum Key: Equatable, Sendable {
    case empty
    case figure(Double)
    case day(String)
    case words(String)
    /// Two currencies have no order, so each stands by itself.
    case money(currency: String, minor: Double)
  }

  /// An empty field stands last in both directions, and of two alike the older row stands first.
  static func sorted(_ rows: [TrackerRow], by field: TrackerField, isDown: Bool) -> [TrackerRow] {
    rows.map { (row: $0, key: key($0.data[field.name], field)) }.sorted { a, b in
      switch (a.key, b.key) {
      case (.empty, .empty): return a.row.id < b.row.id
      case (.empty, _): return false
      case (_, .empty): return true
      default:
        let order = compare(a.key, b.key)
        if order == .orderedSame { return a.row.id < b.row.id }
        return (order == .orderedAscending) != isDown
      }
    }.map(\.row)
  }

  static func key(_ value: JSONValue?, _ field: TrackerField) -> Key {
    guard let value, value != .null else { return .empty }
    switch field.type {
    case .number: return figure(value).map(Key.figure) ?? .words(text(value))
    case .money:
      guard let amount = TrackerMoney(value) else { return .words(text(value)) }
      return .money(currency: amount.currency, minor: Double(amount.minor))
    case .datetime:
      guard let time = PlaceTime(value) else { return .words(text(value)) }
      return .figure(time.moment.timeIntervalSince1970)
    // In the order of the owner: "lead" comes before "meeting".
    case .select:
      let place = field.options?.firstIndex(of: text(value))
      return .figure(Double(place ?? -1))
    case .date: return .day(text(value))
    case .text, .person, .url, .unknown: return .words(folded(text(value)))
    }
  }

  static func compare(_ a: Key, _ b: Key) -> ComparisonResult {
    switch (a, b) {
    case (.figure(let a), .figure(let b)): order(a, b)
    case (.day(let a), .day(let b)): order(a, b)
    case (.words(let a), .words(let b)):
      a.compare(b, options: .numeric, range: nil, locale: Locale(identifier: "en"))
    case (.money(let own, let a), .money(let other, let b)):
      own == other ? order(a, b) : order(own, other)
    // An old value that its field cannot read stands behind those that it can.
    default: order(rank(a), rank(b))
    }
  }

  private static func order<Value: Comparable>(_ a: Value, _ b: Value) -> ComparisonResult {
    a < b ? .orderedAscending : a > b ? .orderedDescending : .orderedSame
  }

  private static func rank(_ key: Key) -> Int {
    switch key {
    case .figure, .day, .money: 0
    case .words: 1
    case .empty: 2
    }
  }

  /// A text without its case and its outer blanks, as the daemon compares it.
  static func folded(_ text: String) -> String {
    text.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace)
      .joined(separator: " ").lowercased()
  }

  static func figure(_ value: JSONValue?) -> Double? {
    switch value {
    case .integer(let whole): Double(whole)
    case .number(let number): number
    default: nil
    }
  }

  /// A number with all its digits and no exponent: "0.00001".
  static func plain(_ value: JSONValue) -> String {
    decimal(value).map { NSDecimalNumber(decimal: $0).stringValue } ?? text(value)
  }

  /// Every digit that the daemon wrote. Nil: it is no number, or beyond any that is counted with.
  static func decimal(_ value: JSONValue?) -> Decimal? {
    switch value {
    case .integer(let whole): return Decimal(whole)
    case .number(let number):
      // The shortest text that is read as this very number again.
      let found = Decimal(string: String(number), locale: Locale(identifier: "en_US_POSIX"))
      return found?.isNaN == false ? found : nil
    default: return nil
    }
  }

  static func text(_ value: JSONValue) -> String {
    switch value {
    case .string(let text): text
    case .integer(let whole): String(whole)
    case .number(let number): String(number)
    case .null: ""
    default: (try? JSONEncoder().encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
  }
}
