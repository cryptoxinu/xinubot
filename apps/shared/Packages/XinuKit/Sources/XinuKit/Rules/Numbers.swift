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
    self.n = Rules.sound(n)
    self.unit = unit
  }

  /// Beyond this a number has lost its units, and nothing can count with it.
  public static let most = 1e15
  static func holds(_ n: Double) -> Bool { abs(n) <= most }

  public init?(_ value: JSONValue?) {
    guard case .number(let amount) = Amount.read(value) else { return nil }
    self = amount
  }

  /// What a cell says: a number, or why it is none.
  enum Reading {
    case number(Amount)
    /// It can be read in two ways: "1.450 km".
    case unclear
    /// No view may hold it.
    case tooLarge
    /// It holds a digit and is no number that can be read: "2 x 30 EUR".
    case unread
    case none
  }

  static func read(_ value: JSONValue?) -> Reading {
    if let n = value?.double { return holds(n) ? .number(Amount(n: n)) : .tooLarge }
    guard case .string(let text) = value, let parts = AmountText.scalars(text) else { return .none }
    guard let found = AmountText(parts) else {
      return parts.contains(where: AmountText.isDigit) ? .unread : .none
    }
    guard let n = found.digits else { return .unclear }
    return holds(n) ? .number(Amount(n: found.minus ? -n : n, unit: found.unit)) : .tooLarge
  }

  static func isTooLarge(_ value: JSONValue?) -> Bool {
    if case .tooLarge = read(value) { true } else { false }
  }
  static func isUnread(_ value: JSONValue?) -> Bool {
    if case .unread = read(value) { true } else { false }
  }

  fileprivate static let codes: Set<String> = [
    "EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "JPY", "CZK", "HUF", "RON", "TRY",
    "CAD",
    "AUD", "NZD", "INR", "CNY", "BRL", "MXN", "ZAR",
  ]
  /// Signs and ways to write one currency. "3 try" is no money.
  private static let sameUnit = [
    "€": "EUR", "£": "GBP", "euro": "EUR", "euros": "EUR", "Euro": "EUR", "Euros": "EUR",
    "US$": "USD", "CA$": "CAD", "AU$": "AUD", "A$": "AUD", "NZ$": "NZD", "MX$": "MXN", "R$": "BRL",
  ]

  fileprivate static func coded(_ unit: String) -> String {
    if codes.contains(unit) { return unit }
    let code = unit.uppercased()
    if codes.contains(code), code != "TRY" { return code }
    return unit.count > 1 && unit.hasSuffix("$") ? sameUnit[unit] ?? unit : unit
  }

  /// Whether an amount in this unit is money: "EUR" is, "EUR/l" is a price of something else.
  static func isMoney(_ unit: String) -> Bool {
    ["€", "$", "£", "¥", "kr", "zł", "Kč"].contains(unit) || codes.contains(canonical(unit))
  }

  /// The signs that several currencies share.
  private static let shared: [String: Set<String>] = [
    "$": ["USD", "CAD", "AUD", "NZD"], "¥": ["JPY", "CNY"], "kr": ["SEK", "NOK", "DKK"],
  ]

  /// The currency that a unit begins with, as "EUR per night" and "€ so far" do, else nothing.
  static func money(in unit: String) -> String {
    let words = unit.split(whereSeparator: { $0.isWhitespace || $0 == "/" })
    guard let first = words.first.map({ canonical(String($0)) }), isMoney(first) else { return "" }
    return first
  }

  /// Whether both are money and cannot be one currency. "$" may be either of USD and CAD.
  static func isOtherMoney(_ a: String, _ b: String) -> Bool {
    let (x, y) = (money(in: a), money(in: b))
    if x.isEmpty || y.isEmpty || x == y { return false }
    return shared[x]?.contains(y) != true && shared[y]?.contains(x) != true
  }

  /// Two signs of one currency.
  static func canonical(_ unit: String) -> String { sameUnit[unit] ?? coded(unit) }
}

/// The parts of a text that is one number with its unit. It is read by hand: a table has a thousand such cells, and each
/// move of a control reads them all again.
private struct AmountText {
  var number: [UInt8] = []
  var unit = ""
  var minus = false
  /// Its thousands are parted by spaces or apostrophes, so that a dot or a comma is its decimal.
  private var spaced = false

  private static let signs = "+-−–".unicodeScalars
  private static let fronts =
    ["€", "£", "¥", "$", "US$", "CA$", "AU$", "A$", "NZ$", "MX$", "R$"].map {
      Array($0.unicodeScalars)
    }
  private static let codes = Amount.codes.map { Array($0.unicodeScalars) }
  private static let about = ["ca", "circa", "about", "approx", "etwa", "rund"]

  /// The text without what stands around it, or nil where it holds no digit: most cells are words.
  static func scalars(_ text: String) -> ArraySlice<Unicode.Scalar>? {
    guard text.utf8.contains(where: { (48...57).contains($0) }) else { return nil }
    return withoutSource(trimmed(Array(text.unicodeScalars)[...]))
  }

  private static func trimmed(_ text: ArraySlice<Unicode.Scalar>) -> ArraySlice<Unicode.Scalar> {
    var text = text.drop(while: isSpace)
    while let last = text.last, isSpace(last) { text.removeLast() }
    return text
  }

  init?(_ text: ArraySlice<Unicode.Scalar>) {
    guard let first = text.first else { return nil }
    let plain = AmountText.isDigit(first)
    var rest = plain ? text : AmountText.withoutAbout(text)
    if let last = rest.last, AmountText.isStar(last) {
      while let last = rest.last, AmountText.isStar(last) { rest.removeLast() }
      if let last = rest.last, AmountText.isSpace(last) { rest.removeLast() }
    }
    let space = { (rest: inout ArraySlice<Unicode.Scalar>) in
      if let first = rest.first, AmountText.isSpace(first) { rest.removeFirst() }
    }
    let sign = { (rest: inout ArraySlice<Unicode.Scalar>) -> Unicode.Scalar? in
      guard let first = rest.first, AmountText.signs.contains(first) else { return nil }
      rest.removeFirst()
      return first
    }
    let before = sign(&rest)
    space(&rest)
    let front = plain ? [] : AmountText.front(rest)
    rest = rest.dropFirst(front.count)
    space(&rest)
    let after = sign(&rest)
    space(&rest)
    if before != nil, after != nil { return nil }
    minus = (before ?? after).map { $0 != "+" } ?? false
    for (end, isSpaced) in [
      (AmountText.grouped(rest, by: "'’\u{a0}\u{2009}\u{202f} ", decimals: ".,"), true),
      (AmountText.grouped(rest, by: ",", decimals: "."), false),
      (AmountText.grouped(rest, by: ".", decimals: ","), false), (AmountText.plain(rest), false),
    ] {
      guard let end, let behind = AmountText.unit(AmountText.withoutDash(rest[end...])) else {
        continue
      }
      number = rest[..<end].filter { AmountText.isDigit($0) || $0 == "." || $0 == "," }
        .map { UInt8($0.value) }
      spaced = isSpaced
      let own = AmountText.trimmed(front.isEmpty ? behind : front)
      unit = own.isEmpty ? "" : Amount.coded(String(String.UnicodeScalarView(own)))
      return
    }
    return nil
  }

  /// "€", "US$", or a code before a number.
  private static func front(_ text: ArraySlice<Unicode.Scalar>) -> ArraySlice<Unicode.Scalar> {
    if let sign = fronts.first(where: { text.starts(with: $0) }) { return text.prefix(sign.count) }
    guard let code = codes.first(where: { text.starts(with: $0) }),
      let next = text.dropFirst(code.count).first,
      isSpace(next) || isDigit(next) || signs.contains(next)
    else { return [] }
    return text.prefix(code.count)
  }

  /// Without the mark of a source, as the bot writes it and as the view shows it: "[s3]", "(shop.example)".
  private static func withoutSource(
    _ text: ArraySlice<Unicode.Scalar>
  ) -> ArraySlice<Unicode.Scalar> {
    var now = text
    while let last = now.last, last == ")" || last == "]",
      let open = now.lastIndex(of: last == ")" ? "(" : "[")
    {
      let inside = String(String.UnicodeScalarView(now[(open + 1)...].dropLast()))
      let site = /(?:(?:[\p{L}\p{N}_:\-]+\.)+\p{L}[\p{L}\p{N}:\-]+|source not found)/
      let isSource =
        last == "]"
        ? inside.wholeMatch(of: /s[0-9]+(?:[,;]\s?s[0-9]+)*/) != nil
        : inside.split(separator: ", ", omittingEmptySubsequences: false).allSatisfy {
          $0.wholeMatch(of: site) != nil
        }
      if !isSource { break }
      now = trimmed(now[..<open])
    }
    return now
  }

  /// "ca. 300 EUR" is 300 EUR.
  private static func withoutAbout(
    _ text: ArraySlice<Unicode.Scalar>
  ) -> ArraySlice<Unicode.Scalar> {
    guard let first = text.first else { return text }
    var rest = text
    if first == "~" || first == "≈" {
      rest = rest.dropFirst()
    } else {
      let letters = rest.prefix { $0.isASCII && $0.properties.isAlphabetic }
      let word = String(String.UnicodeScalarView(letters)).lowercased()
      guard about.contains(word), let next = rest.dropFirst(letters.count).first else {
        return text
      }
      let dotted = next == "." && (word == "ca" || word == "approx")
      if !dotted, !isSpace(next) { return text }
      rest = rest.dropFirst(letters.count + (dotted ? 1 : 0))
    }
    if let next = rest.first, isSpace(next) { rest = rest.dropFirst() }
    return rest
  }

  /// "300,- €" and "300.– CHF" are whole.
  private static func withoutDash(_ text: ArraySlice<Unicode.Scalar>) -> ArraySlice<Unicode.Scalar>
  {
    guard let first = text.first, first == "." || first == "," else { return text }
    let dashes = text.dropFirst().prefix(2).prefix { "-–—".unicodeScalars.contains($0) }.count
    return dashes == 0 ? text : text.dropFirst(1 + dashes)
  }

  static func isDigit(_ c: Unicode.Scalar) -> Bool { ("0"..."9").contains(c) }
  private static func isStar(_ c: Unicode.Scalar) -> Bool { c == "*" || c == "†" || c == "‡" }
  private static func isSpace(_ c: Unicode.Scalar) -> Bool {
    c.isASCII ? c == " " || (9...13).contains(c.value) : c.properties.isWhitespace
  }

  /// The end of "1,284.30": at most three digits, then groups of three. No group of thousands begins with a zero.
  private static func grouped(
    _ text: ArraySlice<Unicode.Scalar>, by marks: String, decimals: String
  ) -> Int? {
    guard let first = text.first, first != "0" else { return nil }
    var at = digits(text, from: text.startIndex)
    guard (1...3).contains(at - text.startIndex) else { return nil }
    let start = at
    while at + 3 < text.endIndex, marks.unicodeScalars.contains(text[at]),
      text[at + 1...at + 3].allSatisfy(isDigit)
    { at += 4 }
    if at == start { return nil }
    guard at < text.endIndex, decimals.unicodeScalars.contains(text[at]) else { return at }
    return self.decimals(text, at, text[at])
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
  private static func unit(_ text: ArraySlice<Unicode.Scalar>) -> ArraySlice<Unicode.Scalar>? {
    var text = text
    if let first = text.first, isSpace(first) { text = text.dropFirst() }
    guard let first = text.first else { return text }
    guard !isSpace(first), !",.;:".unicodeScalars.contains(first), text.count <= 20,
      !text.contains(where: isDigit)
    else { return nil }
    return text
  }

  /// The number, or nil where only the writer knows it: "1.450 km". Money has no third decimal.
  var digits: Double? {
    let (dot, comma) = (UInt8(ascii: "."), UInt8(ascii: ","))
    if spaced { return value(number.map { $0 == comma ? dot : $0 }) }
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
  static func tidy(_ n: Double) -> Double {
    n.isFinite ? Double(String(format: "%.11e", n)) ?? n : n > 0 ? most : n < 0 ? -most : 0
  }

  static func half(_ n: Double) -> Double { (n + 0.5).rounded(.down) }

  /// All of them together. What is left of 0.1 + 0.2 - 0.3 is dust and no amount, and how much of it there can be depends
  /// on the size of the numbers: beside small ones a billionth is a real value.
  static func sum(_ list: [Double]) -> Double {
    let all = list.reduce(0, +)
    let size = list.reduce(0) { $0 + abs($1) }
    return abs(all) <= size * Double(list.count) * Double.ulpOfOne ? 0 : tidy(all)
  }

  /// Less than this nobody has written down: it is what a computer leaves of a zero.
  private static let least = 1e-15

  /// 1284.3 is "1,284.30" where it is money, "1,284.3" elsewhere. What is not nothing never reads as 0.
  public static func sayNumber(_ n: Double, unit: String = "", decimals: Int? = nil) -> String {
    let size = abs(n)
    let money = unit.firstMatch(of: /^(?:[€$£¥]|[A-Z]{3})/) != nil
    let whole = tidy(size) == tidy(size).rounded()
    let isSmall = size >= least && half(tidy(size * pow(10, Double(decimals ?? 2)))) == 0
    // Two digits of it, wherever they begin.
    let places = isSmall ? 1 - Int(log10(size).rounded(.down)) : decimals ?? (whole ? 0 : 2)
    let scale = pow(10, Double(places))
    var text = String(format: "%.\(places)f", half(tidy(size * scale)) / scale)
    if isSmall || (decimals == nil && !money), text.contains(".") {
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

  /// A share or a change in percent: with one decimal, and more only where it would read as nothing.
  static func sayPercent(_ n: Double) -> String {
    let tenth = half(n * 10) / 10
    return sayNumber(tenth == 0 ? n : tenth) + "%"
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
