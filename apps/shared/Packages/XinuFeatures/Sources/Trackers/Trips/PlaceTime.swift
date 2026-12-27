import Foundation
import XinuProtocol

/// A time as the clock of its place shows it: `2027-03-12T09:30` in `Europe/Lisbon`. It is never moved to the zone of
/// this device, and only its moment puts times of several zones into one order.
struct PlaceTime: Equatable, Sendable {
  /// `2027-03-12T09:30`, as the clock there shows it.
  let shown: String
  let zone: TimeZone
  /// The time read as if it were UTC, for arithmetic with the clock of the place alone.
  private let onItsClock: Date

  /// Nil for a plain date, for a zone that this device does not know, and for what is no time.
  init?(_ value: JSONValue?) {
    guard case .object(let fields)? = value, case .string(let local)? = fields["local"],
      case .string(let name)? = fields["timeZone"]
    else { return nil }
    self.init(local, name)
  }

  init?(_ local: String, _ name: String) {
    guard local.wholeMatch(of: /\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d/) != nil,
      let zone = TimeZone(identifier: name), let read = Self.date(local),
      // The calendar has no 30 February, and a reader that is kind makes 2 March of it.
      Self.words(read) == local
    else { return nil }
    (self.shown, self.zone, onItsClock) = (local, zone, read)
  }

  var day: String { String(shown.prefix(10)) }
  /// `09:30`.
  var hour: String { String(shown.suffix(5)) }

  /// As the daemon reckons it (`momentOf` in `daemon/src/trackers/values.ts`): twice, as the first guess can lie on the
  /// other side of a change of the clocks. The order of a trip is the same here and there.
  var moment: Date {
    func offset(_ date: Date) -> TimeInterval { TimeInterval(zone.secondsFromGMT(for: date)) }
    let first = onItsClock.addingTimeInterval(-offset(onItsClock))
    return onItsClock.addingTimeInterval(-offset(first))
  }

  func at(_ hour: String) -> PlaceTime? { PlaceTime("\(day)T\(hour)", zone.identifier) }

  enum ClockChange: Equatable { case skipped, twice }

  /// What a change of the clocks does to this very time. Nil on every other day.
  var clockChange: ClockChange? {
    // No zone changes its clocks twice within two days, so these are all the offsets that this hour can have.
    let offsets = Set(
      [-Self.aDay, Self.aDay].map { near in
        zone.secondsFromGMT(for: moment.addingTimeInterval(near))
      })
    let real = offsets.filter { offset in
      zone.secondsFromGMT(for: onItsClock.addingTimeInterval(TimeInterval(-offset))) == offset
    }
    return real.isEmpty ? .skipped : real.count > 1 ? .twice : nil
  }

  /// "New York": the zone as people name it. One without a town is named as it is.
  var town: String { Self.town(of: zone.identifier) }

  static func town(of name: String) -> String {
    guard let slash = name.lastIndex(of: "/"), !name.hasPrefix("Etc/") else { return name }
    return String(name[name.index(after: slash)...]).replacing("_", with: " ")
  }

  /// "Sun 28 Mar", and with the year where it is asked for.
  func dayWords(withYear: Bool = false) -> String {
    let style = Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).day().month(.abbreviated)
    return onItsClock.formatted(withYear ? style.year() : style)
  }

  var hourWords: String { onItsClock.formatted(Date.FormatStyle(timeZone: .gmt).hour().minute()) }

  /// "Sun 28 Mar 2027, 09:30, Lisbon time".
  var whole: String { "\(dayWords(withYear: true)), \(hourWords), \(town) time" }

  /// The nights between two days of the calendar, whatever the clocks do.
  static func days(from: String, to: String) -> Int {
    guard let from = date("\(from)T00:00"), let to = date("\(to)T00:00") else { return 0 }
    return Int((to.timeIntervalSince(from) / aDay).rounded())
  }

  /// The day so many days later.
  static func day(_ from: String, plus days: Int) -> String {
    guard let date = date("\(from)T00:00") else { return from }
    return String(words(date.addingTimeInterval(TimeInterval(days) * aDay)).prefix(10))
  }

  /// "7 May".
  static func words(ofDay day: String) -> String {
    guard let date = date("\(day)T00:00") else { return day }
    return date.formatted(Date.FormatStyle(timeZone: .gmt).day().month(.wide))
  }

  static func date(_ local: String) -> Date? { try? Date("\(local):00Z", strategy: .iso8601) }

  /// `2027-03-12T09:30`, as the daemon writes it.
  static func words(_ date: Date) -> String {
    let style = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()
      .time(includingFractionalSeconds: false)
    return String(date.formatted(style).prefix(16))
  }

  private static let aDay: TimeInterval = 24 * 60 * 60
}
