import Foundation
import XinuProtocol

/// The rules of a view that code works out, on the host and in both apps alike. `daemon/src/views/` holds the same in
/// TypeScript, and `proto/vectors/views-v1.json` holds both to it.
public enum Rules {}

/// A number with its unit, as people write it: "1,284.30 EUR", "−6.2%", "€12".
public struct Amount: Equatable, Sendable {
  public var n: Double
  public var unit: String

  public init(n: Double, unit: String = "") {
    self.n = n
    self.unit = unit
  }

  public init?(_ value: JSONValue?) {
    if let n = value?.double {
      self.init(n: n)
      return
    }
    guard let parts = Amount.parts(value), let n = Amount.digits(parts.number, unit: parts.unit)
    else { return nil }
    self.init(n: parts.minus ? -n : n, unit: parts.unit)
  }

  /// Whether a text is a number that can be read in two ways.
  static func isUnclear(_ value: JSONValue?) -> Bool {
    parts(value).map { digits($0.number, unit: $0.unit) == nil } ?? false
  }

  private static func parts(_ value: JSONValue?) -> (number: String, unit: String, minus: Bool)? {
    guard let text = value?.text?.trimmingCharacters(in: .whitespacesAndNewlines)
    else { return nil }
    let numbers = [
      /[1-9][0-9]{0,2}(?:[,\u{a0}\u{202f} ][0-9]{3})+(?:\.[0-9]+)?/,
      /[1-9][0-9]{0,2}(?:\.[0-9]{3})+(?:,[0-9]+)?/,
      /[0-9]+(?:[.,][0-9]+)?/,
    ]
    let end = /\s?([^0-9\s,.;:][^0-9]{0,19})?/.matchingSemantics(.unicodeScalar)
    guard let start = text.prefixMatch(of: /([€$£¥]?)\s?([+\-−–]?)\s?/) else { return nil }
    let rest = text[start.range.upperBound...]
    for number in numbers {
      guard let found = rest.prefixMatch(of: number.matchingSemantics(.unicodeScalar)),
        let after = rest[found.range.upperBound...].wholeMatch(of: end)
      else { continue }
      let unit = after.1.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
      return (
        number: String(found.0), unit: start.1.isEmpty ? unit : String(start.1),
        minus: !start.2.isEmpty && start.2 != "+"
      )
    }
    return nil
  }

  /// The number of a text, or nil where only the writer knows it: "1.450 km". Money has no third decimal.
  private static func digits(_ text: String, unit: String) -> Double? {
    let plain = text.filter { !"\u{a0}\u{202f} ".contains($0) }
    if plain.wholeMatch(of: /[1-9][0-9]{0,2}\.[0-9]{3}/) != nil, !isMoney(unit) {
      return unit == "%" ? Double(plain) : nil
    }
    if plain.wholeMatch(of: /[1-9][0-9]{0,2}(\.[0-9]{3})+(,[0-9]+)?/) != nil {
      return Double(plain.replacing(".", with: "").replacing(",", with: "."))
    }
    if plain.wholeMatch(of: /[1-9][0-9]{0,2}(,[0-9]{3})+(\.[0-9]+)?/) != nil {
      return Double(plain.replacing(",", with: ""))
    }
    return Double(plain.replacing(",", with: "."))
  }

  private static let currencies: Set<String> = [
    "€", "$", "£", "¥", "EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "JPY", "CZK", "HUF",
    "RON", "TRY", "CAD", "AUD", "NZD", "INR", "CNY", "BRL", "MXN", "ZAR", "euro", "euros", "Euro",
    "Euros", "kr", "zł", "Kč",
  ]

  /// Whether an amount in this unit is money: "EUR" is, "EUR/l" is a price of something else.
  static func isMoney(_ unit: String) -> Bool { currencies.contains(unit) }

  /// Two signs of one currency.
  static func canonical(_ unit: String) -> String {
    ["€": "EUR", "£": "GBP", "euro": "EUR", "euros": "EUR", "Euro": "EUR", "Euros": "EUR"][unit]
      ?? unit
  }
}

/// "2027-03-11", "15:30", "2027-03-11T15:30" and the same with "Z" or "+01:00".
public struct Moment: Equatable, Sendable {
  /// Days since 1970, or nil for a time with no date.
  public var day: Int?
  /// Minutes since midnight, or nil for a date with no time.
  public var minute: Int?
  /// Minutes ahead of UTC, or nil when the text does not say.
  public var offset: Int?

  public init?(_ value: JSONValue?) { self.init(value?.text) }

  public init?(_ text: String?) {
    let form =
      /(?:([0-9]{4})-([0-9]{2})-([0-9]{2}))?(?:[T ]?([0-9]{1,2}):([0-9]{2})(?::[0-9]{2}(?:\.[0-9]+)?)?\s?(Z|[+\-][0-9]{2}:?[0-9]{2})?)?/
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
      let found = text.wholeMatch(of: form)
    else { return nil }
    if let year = found.1.flatMap({ Int($0) }), let month = found.2.flatMap({ Int($0) }),
      let date = found.3.flatMap({ Int($0) })
    {
      day = Moment.days(year: year, month: month, date: date)
      guard let day, Moment.text(day) == text.prefix(10) else { return nil }
    }
    guard let hour = found.4.flatMap({ Int($0) }), let minute = found.5.flatMap({ Int($0) }) else {
      if day == nil { return nil }
      return
    }
    guard hour <= 24, minute <= 59 else { return nil }
    self.minute = hour * 60 + minute
    offset = found.6.map { zone in
      if zone == "Z" { return 0 }
      let minutes = (Int(zone.dropFirst().prefix(2)) ?? 0) * 60 + (Int(zone.suffix(2)) ?? 0)
      return zone.hasPrefix("-") ? -minutes : minutes
    }
  }

  /// The day of a date, of a date with its time, or the first of a month such as "2027-03". Nil for anything else.
  static func day(_ value: JSONValue?) -> Moment? {
    let text = value?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let month = text.wholeMatch(of: /[0-9]{4}-[0-9]{2}/) != nil
    guard let moment = Moment(month ? "\(text)-01" : text), moment.day != nil else { return nil }
    return moment
  }

  /// One number to order moments by, in minutes.
  public var instant: Int { (day ?? 0) * 1440 + (minute ?? 0) - (offset ?? 0) }

  /// The days since 1970 of a date in the calendar that ISO 8601 uses.
  private static func days(year: Int, month: Int, date: Int) -> Int {
    let y = month <= 2 ? year - 1 : year
    let era = (y >= 0 ? y : y - 399) / 400
    let ofEra = y - era * 400
    let ofYear = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + date - 1
    return era * 146_097 + ofEra * 365 + ofEra / 4 - ofEra / 100 + ofYear - 719_468
  }

  /// "2027-03-11" for a day counted from 1970.
  public static func text(_ day: Int) -> String {
    let z = day + 719_468
    let era = (z >= 0 ? z : z - 146_096) / 146_097
    let ofEra = z - era * 146_097
    let year = (ofEra - ofEra / 1460 + ofEra / 36_524 - ofEra / 146_096) / 365
    let ofYear = ofEra - (365 * year + year / 4 - year / 100)
    let m = (5 * ofYear + 2) / 153
    let month = m < 10 ? m + 3 : m - 9
    let y = year + era * 400 + (month <= 2 ? 1 : 0)
    return String(format: "%04d-%02d-%02d", y, month, ofYear - (153 * m + 2) / 5 + 1)
  }
}

extension Rules {
  /// 12 digits, so that 0.1 + 0.2 is 0.3 in both languages.
  static func tidy(_ n: Double) -> Double { Double(String(format: "%.11e", n)) ?? n }

  static func half(_ n: Double) -> Double { (n + 0.5).rounded(.down) }

  /// 1284.3 is "1,284.30" where it is money, "1,284.3" elsewhere.
  public static func sayNumber(_ n: Double, unit: String = "", decimals: Int? = nil) -> String {
    let size = abs(n)
    let money = unit.firstMatch(of: /^(?:[€$£¥]|[A-Z]{3})/) != nil
    let whole = tidy(size) == tidy(size).rounded()
    let places = decimals ?? (whole ? 0 : 2)
    let scale = pow(10, Double(places))
    var text = String(format: "%.\(places)f", half(tidy(size * scale)) / scale)
    if decimals == nil, !money, text.contains(".") {
      while text.hasSuffix("0") { text.removeLast() }
      if text.hasSuffix(".") { text.removeLast() }
    }
    let parts = text.split(separator: ".", maxSplits: 1)
    let left = parts.first.map(String.init) ?? "0"
    var grouped = ""
    for (i, digit) in left.enumerated() {
      if i > 0, (left.count - i).isMultiple(of: 3) { grouped.append(",") }
      grouped.append(digit)
    }
    let zero = Double(text) == 0
    return (n < 0 && !zero ? "−" : "") + grouped + (parts.count > 1 ? ".\(parts[1])" : "")
  }

  /// The number with its unit: "26%", "10,412.60 EUR", "€12".
  public static func sayAmount(_ n: Double, unit: String = "", decimals: Int? = nil) -> String {
    let number = sayNumber(n, unit: unit, decimals: decimals)
    if ["€", "$", "£", "¥"].contains(unit) {
      return number.hasPrefix("−") ? "−\(unit)\(number.dropFirst())" : unit + number
    }
    let close = unit.isEmpty || ["%", "°", "×"].contains { unit.hasPrefix($0) }
    return close ? number + unit : "\(number) \(unit)"
  }

  /// Minutes as "45 min", "4 h" or "4 h 15".
  public static func saySpan(_ minutes: Double) -> String {
    let all = Int(half(minutes))
    let (h, m) = (all / 60, all % 60)
    if h == 0 { return "\(m) min" }
    return m == 0 ? "\(h) h" : "\(h) h \(String(format: "%02d", m))"
  }

  /// The time in "2027-03-11T18:30", or the text itself where there is none.
  public static func clock(_ text: String) -> String {
    guard let minute = Moment(text)?.minute else { return text }
    return "\(minute / 60):\(String(format: "%02d", minute % 60))"
  }

  /// "29 minutes old": the clock minus the time the head shows, never typed by a bot. Both in milliseconds.
  public static func sayAge(now: Millis, asOf: Millis) -> String {
    let minutes = max(0, now / 60_000 - asOf / 60_000)
    let say = { (n: Int, what: String) in "\(n) \(what)\(n == 1 ? "" : "s") old" }
    if minutes < 1 { return "Just now" }
    if minutes < 60 { return say(minutes, "minute") }
    if minutes < 48 * 60 { return say(minutes / 60, "hour") }
    return say(minutes / 1440, "day")
  }

  static func text(_ value: JSONValue?) -> String {
    switch value {
    case .string(let text): text
    case .bool(let flag): flag ? "true" : "false"
    case .integer(let whole): String(whole)
    case .number(let number):
      number == number.rounded() && abs(number) < 9e15 ? String(Int64(number)) : "\(number)"
    case nil, .null, .array, .object: ""
    }
  }
}
