import Foundation
import XinuCards
import XinuProtocol

/// What the app says about a tracker, its fields and its values.
enum TrackerWords {
  static func field(_ name: String) -> String { RecordWords.field(name) }

  /// Text of a row in which nothing hides: it may have come from outside.
  static func seen(_ text: String) -> String { MarkedText.legible(text) }

  /// The tag of a row that no bot and no hand of the owner wrote.
  static func tag(_ origin: Origin) -> String? {
    switch origin {
    case .untrusted: String(localized: "From outside")
    case .imported: String(localized: "Imported")
    case .owner, .agent, .system, .unknown: nil
    }
  }

  static func note(_ origin: Origin) -> String? {
    switch origin {
    case .untrusted: String(localized: "This came from outside. Check it before you rely on it.")
    case .imported: String(localized: "This was imported. Nobody has checked it here.")
    case .owner, .agent, .system, .unknown: nil
    }
  }

  /// A value for a person. `shown` is how the daemon says it, for what this version cannot read. Nil: it is empty.
  static func value(
    _ value: JSONValue?, _ field: TrackerField, people: [String: String] = [:],
    shown: JSONValue? = nil
  ) -> String? {
    guard let value, value != .null else { return nil }
    switch field.type {
    case .number:
      if let number = TrackerOrder.decimal(value) { return figure(number) }
    case .money:
      if let money = TrackerMoney(value) {
        return money.decimal.formatted(.currency(code: money.currency))
      }
    case .date:
      if case .string(let day) = value, let date = PlaceTime.date("\(day)T00:00") {
        let style = Date.FormatStyle(timeZone: .gmt).day().month(.abbreviated).year()
        return date.formatted(style)
      }
    case .datetime:
      if let time = PlaceTime(value) { return time.whole }
    case .select:
      if case .string(let option) = value { return seen(self.field(option)) }
    case .person:
      if case .string(let id) = value {
        return people[id].map(seen) ?? String(localized: "Somebody")
      }
    case .text, .url:
      if case .string(let text) = value { return seen(text) }
    case .unknown: break
    }
    if case .string(let words)? = shown { return seen(words) }
    return seen(TrackerOrder.text(value))
  }

  /// With every digit that it has, in the way of the region: "-0.004", "9,007,199,254,740,991".
  static func figure(_ number: Decimal, locale: Locale = .current) -> String {
    let style = Decimal.FormatStyle(locale: locale).precision(.fractionLength(0...most))
    return number.formatted(style)
  }
  private static let most = 40

  static let empty = String(localized: "Empty")

  static func view(_ name: String) -> String { name.replacing("_", with: " ") }

  /// "Amount, high to low".
  static func sort(_ field: TrackerField, isDown: Bool) -> String {
    "\(self.field(field.name)), \(direction(field.type, isDown: isDown))"
  }

  static func direction(_ type: TrackerField.TypeName, isDown: Bool) -> String {
    switch type {
    case .number, .money:
      isDown ? String(localized: "high to low") : String(localized: "low to high")
    case .date, .datetime:
      isDown ? String(localized: "latest first") : String(localized: "earliest first")
    case .select: isDown ? String(localized: "last to first") : String(localized: "first to last")
    case .text, .person, .url, .unknown:
      isDown ? String(localized: "Z to A") : String(localized: "A to Z")
    }
  }

  static let offline = String(localized: "Changes need a connection to your Mac.")
  static let approvedFigure = String(
    localized: "You approved this figure, so it is not changed here.")
  static let gone = String(localized: "This row was removed in the meantime. Nothing was written.")
  static let overtaken = String(
    localized:
      "Something was deleted for good in the meantime, so this was not saved. Look at the row as it is now."
  )
  static let names = String(
    localized: "The row is known by this, so it cannot be empty.")
  static let elsewhere = String(
    localized: "This takes one more step. Answer it in Suggestions.")
  static let taken = String(
    localized: "Another row already has these values. Nothing was written.")
  static let review = String(
    localized: "This row changed or waits for your yes elsewhere. Nothing was written.")
}
