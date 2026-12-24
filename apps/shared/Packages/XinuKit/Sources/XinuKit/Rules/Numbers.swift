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

  /// Beyond this a number has lost its units, and nothing can count with it.
  public static let most = 1e15
  static func holds(_ n: Double) -> Bool { abs(n) <= most }

  public init?(_ value: JSONValue?) {
    if let n = value?.double {
      guard Amount.holds(n) else { return nil }
      self.init(n: n)
      return
    }
    guard let parts = AmountText(value?.text), let n = parts.digits, Amount.holds(n)
    else { return nil }
    self.init(n: parts.minus ? -n : n, unit: parts.unit)
  }

  /// Whether a text is a number that can be read in two ways.
  static func isUnclear(_ value: JSONValue?) -> Bool {
    AmountText(value?.text).map { $0.digits == nil } ?? false
  }

  /// Whether it is a number, or a text of one, that no view may hold.
  static func isTooLarge(_ value: JSONValue?) -> Bool {
    if let n = value?.double { return !holds(n) }
    return AmountText(value?.text)?.digits.map { !holds($0) } ?? false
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

/// The parts of a text that is one number with its unit. It is read by hand: a table has a thousand such cells, and each
/// move of a control reads them all again.
private struct AmountText {
  var number: [UInt8] = []
  var unit = ""
  var minus = false

  init?(_ text: String?) {
    // Longer than any number with its unit; most cells of words end at the first letter.
    guard let text, let first = text.unicodeScalars.first(where: { !AmountText.isSpace($0) }),
      AmountText.isDigit(first) || "€$£¥+-−–".unicodeScalars.contains(first)
    else { return nil }
    var all = Array(text.unicodeScalars)
    while let last = all.last, AmountText.isSpace(last) { all.removeLast() }
    var at = all.firstIndex(of: first) ?? 0
    var sign = ""
    if "€$£¥".unicodeScalars.contains(all[at]) {
      sign = String(all[at])
      at += 1
    }
    if at < all.count, AmountText.isSpace(all[at]) { at += 1 }
    if at < all.count, "+-−–".unicodeScalars.contains(all[at]) {
      minus = all[at] != "+"
      at += 1
    }
    if at < all.count, AmountText.isSpace(all[at]) { at += 1 }
    let rest = all[at...]
    for end in [
      AmountText.grouped(rest, by: ",\u{a0}\u{202f} ", decimal: "."),
      AmountText.grouped(rest, by: ".", decimal: ","), AmountText.plain(rest),
    ] {
      guard let end, let after = AmountText.unit(rest[end...]) else { continue }
      number = rest[..<end].filter { !AmountText.isSpace($0) }.map { UInt8($0.value) }
      unit = sign.isEmpty ? after : sign
      return
    }
    return nil
  }

  private static func isDigit(_ c: Unicode.Scalar) -> Bool { ("0"..."9").contains(c) }
  private static func isSpace(_ c: Unicode.Scalar) -> Bool { c.properties.isWhitespace }

  /// The end of "1,284.30": at most three digits, then groups of three. No group of thousands begins with a zero.
  private static func grouped(
    _ text: ArraySlice<Unicode.Scalar>, by marks: String, decimal: Unicode.Scalar
  ) -> Int? {
    guard let first = text.first, first != "0" else { return nil }
    var at = digits(text, from: text.startIndex)
    guard (1...3).contains(at - text.startIndex) else { return nil }
    let start = at
    while at + 3 < text.endIndex, marks.unicodeScalars.contains(text[at]),
      text[at + 1...at + 3].allSatisfy(isDigit)
    { at += 4 }
    if at == start { return nil }
    return decimals(text, at, decimal)
  }

  private static func plain(_ text: ArraySlice<Unicode.Scalar>) -> Int? {
    let at = digits(text, from: text.startIndex)
    if at == text.startIndex { return nil }
    let end = decimals(text, at, ".")
    return end == at ? decimals(text, at, ",") : end
  }

  private static func decimals(
    _ text: ArraySlice<Unicode.Scalar>, _ at: Int, _ mark: Unicode.Scalar
  ) -> Int {
    guard at < text.endIndex, text[at] == mark else { return at }
    let end = digits(text, from: at + 1)
    return end == at + 1 ? at : end
  }

  private static func digits(_ text: ArraySlice<Unicode.Scalar>, from: Int) -> Int {
    text[from...].firstIndex { !isDigit($0) } ?? text.endIndex
  }

  /// What stands behind the number: nothing, or up to 20 letters and signs with no digit among them.
  private static func unit(_ text: ArraySlice<Unicode.Scalar>) -> String? {
    var text = text
    if let first = text.first, isSpace(first) { text = text.dropFirst() }
    guard let first = text.first else { return "" }
    guard !isSpace(first), !",.;:".unicodeScalars.contains(first), text.count <= 20,
      !text.contains(where: isDigit)
    else { return nil }
    return String(String.UnicodeScalarView(text))
  }

  /// The number, or nil where only the writer knows it: "1.450 km". Money has no third decimal.
  var digits: Double? {
    let (dot, comma) = (UInt8(ascii: "."), UInt8(ascii: ","))
    let dots = number.count { $0 == dot }
    let commas = number.count { $0 == comma }
    let thousands = { (mark: UInt8, other: UInt8) in
      guard let first = number.first, first != UInt8(ascii: "0"),
        let whole = number.split(separator: other, omittingEmptySubsequences: false).first
      else { return false }
      let groups = whole.split(separator: mark, omittingEmptySubsequences: false)
      return groups.count > 1 && (1...3).contains(groups[0].count)
        && groups.dropFirst().allSatisfy { $0.count == 3 }
    }
    if dots == 1, commas == 0, thousands(dot, comma), !Amount.isMoney(unit) {
      return unit == "%" ? value(number) : nil
    }
    if dots > 0, commas < 2, thousands(dot, comma) {
      return value(number.filter { $0 != dot }.map { $0 == comma ? dot : $0 })
    }
    if commas > 0, dots < 2, thousands(comma, dot) { return value(number.filter { $0 != comma }) }
    return value(number.map { $0 == comma ? dot : $0 })
  }

  private func value(_ text: [UInt8]) -> Double? { Double(String(decoding: text, as: UTF8.self)) }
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
    // Most cells are no time, which their first letter and their length say.
    guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines),
      let first = text.utf8.first, (48...57).contains(first) || first == UInt8(ascii: "T"),
      text.utf8.count <= 48, let found = text.wholeMatch(of: form)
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

  /// A number as a whole one, whatever it is: a view that is kept may be older than its rules.
  static func whole(_ n: Double) -> Int {
    n.isNaN ? 0 : Int(min(Amount.most, max(-Amount.most, n)))
  }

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
    let all = whole(half(minutes))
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
