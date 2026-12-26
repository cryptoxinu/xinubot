import Foundation
import XinuProtocol

/// What a text of a view says about time: a date, a time, or both. Everything else is a name.
struct Stamp: Equatable, Sendable {
  let words: String
  /// The start of the day, or the moment itself when there is a time too.
  let date: Date?
  /// Minutes since midnight.
  let minute: Int?

  var isDay: Bool { date != nil && minute == nil }
  var isTime: Bool { date == nil && minute != nil }

  init(_ words: String, calendar: Calendar) {
    self.words = words
    let parts = words.split(whereSeparator: { $0 == "T" || $0 == " " })
    let day = parts.first.flatMap { Self.day(String($0)) }
    let time = (day == nil ? parts.first : parts.dropFirst().first).flatMap {
      Self.time(String($0))
    }
    guard parts.count <= 2, day != nil || (time != nil && parts.count == 1),
      day == nil || parts.count == 1 || time != nil
    else {
      (date, minute) = (nil, nil)
      return
    }
    minute = time?.minute
    guard var day else {
      date = nil
      return
    }
    (day.hour, day.minute) = (time.map { $0.minute / 60 } ?? 0, time.map { $0.minute % 60 } ?? 0)
    var used = calendar
    if let offset = time?.offset, let zone = TimeZone(secondsFromGMT: offset * 60) {
      used.timeZone = zone
    }
    date = used.date(from: day)
  }

  private static func day(_ text: String) -> DateComponents? {
    let parts = text.split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
      let year = Int(parts[0]), let month = Int(parts[1]), (1...12).contains(month),
      let day = Int(parts[2]), (1...31).contains(day)
    else { return nil }
    return DateComponents(year: year, month: month, day: day)
  }

  private static func time(_ text: String) -> (minute: Int, offset: Int?)? {
    var clock = text[...]
    var offset: Int?
    if clock.hasSuffix("Z") {
      clock.removeLast()
      offset = 0
    } else if let sign = clock.lastIndex(where: { $0 == "+" || $0 == "-" }) {
      let zone = clock[clock.index(after: sign)...].filter(\.isNumber)
      guard zone.count == 4, let hours = Int(zone.prefix(2)), let minutes = Int(zone.suffix(2))
      else { return nil }
      offset = (hours * 60 + minutes) * (clock[sign] == "-" ? -1 : 1)
      clock = clock[..<sign]
    }
    let parts = clock.split(separator: ":", omittingEmptySubsequences: false)
    guard (2...3).contains(parts.count), (1...2).contains(parts[0].count), parts[1].count == 2,
      let hour = Int(parts[0]), (0...24).contains(hour), let minute = Int(parts[1]),
      (0...59).contains(minute)
    else { return nil }
    return (hour * 60 + minute, offset)
  }
}

/// The time, the place and the language that a view is drawn in.
struct Clock: Equatable, Sendable {
  let now: Date
  let locale: Locale
  let calendar: Calendar

  init(now: Date, locale: Locale, calendar: Calendar, timeZone: TimeZone) {
    var calendar = calendar
    calendar.locale = locale
    calendar.timeZone = timeZone
    self.now = now
    self.locale = locale
    self.calendar = calendar
  }

  func stamp(_ words: String) -> Stamp { Stamp(words, calendar: calendar) }

  var style: Date.FormatStyle {
    Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
  }

  /// "9:41", or "9:41 AM" where the day has two halves. It is written on a day of 24 hours: on the day that the clocks
  /// change, 15 hours after midnight is not 15:00.
  func time(_ minute: Int) -> String {
    switch locale.hourCycle {
    case .oneToTwelve, .zeroToEleven:
      var even = calendar
      even.timeZone = .gmt
      return Date(timeIntervalSinceReferenceDate: Double(minute) * 60)
        .formatted(
          Date.FormatStyle(locale: locale, calendar: even, timeZone: .gmt).hour().minute())
    default: return "\(minute / 60):" + (minute % 60 < 10 ? "0" : "") + "\(minute % 60)"
    }
  }

  func time(_ date: Date) -> String {
    let parts = calendar.dateComponents([.hour, .minute], from: date)
    return time((parts.hour ?? 0) * 60 + (parts.minute ?? 0))
  }

  /// When something was read: "9:41" today, else its day.
  func read(_ at: Millis) -> String {
    let date = Date(timeIntervalSince1970: Double(at) / 1000)
    return calendar.isDate(date, inSameDayAs: now)
      ? time(date) : dayWord(calendar.startOfDay(for: date))
  }

  /// "read Wed", for a part that was read at another time than the head of its view says.
  func readApart(_ words: String?, from head: Millis?) -> String? {
    guard let words, let date = stamp(words).date else { return nil }
    let isDay = stamp(words).isDay
    if let head {
      let read = Date(timeIntervalSince1970: Double(head) / 1000)
      let isSame =
        isDay
        ? calendar.isDate(date, inSameDayAs: read) : abs(date.timeIntervalSince(read)) < 60
      if isSame { return nil }
    }
    return KitWords.read(
      isDay ? dayWord(date) : self.read(Millis(date.timeIntervalSince1970 * 1000)))
  }

  var today: Date { calendar.startOfDay(for: now) }

  /// The moment of today at which a clock shows this time, also on the day that the clocks change. "24:00" is tomorrow.
  func moment(_ minute: Int) -> Date? {
    let (days, rest) = minute.quotientAndRemainder(dividingBy: 24 * 60)
    return calendar.date(byAdding: .day, value: days, to: today).flatMap {
      calendar.date(bySettingHour: rest / 60, minute: rest % 60, second: 0, of: $0)
    }
  }

  /// The moment as a view writes it: "2027-03-11T09:41".
  var written: String {
    let parts = calendar.dateComponents([.hour, .minute], from: now)
    return "\(key(now))T\(two(parts.hour)):\(two(parts.minute))"
  }

  /// "Sat" inside a week from now, else "9 Feb".
  func dayWord(_ date: Date) -> String {
    let days = calendar.dateComponents([.day], from: today, to: date).day ?? 0
    return abs(days) < 7 ? weekday(date) : shortDay(date)
  }

  func fullDay(_ date: Date) -> String { date.formatted(style.weekday(.wide).day().month(.wide)) }
  func month(_ date: Date) -> String { date.formatted(style.month(.wide)) }
  /// The first letter of a weekday.
  func letter(_ date: Date) -> String { date.formatted(style.weekday(.narrow)) }
  func letter(column: Int) -> String {
    let names = calendar.veryShortStandaloneWeekdaySymbols
    return names[(calendar.firstWeekday - 1 + column) % names.count]
  }
  /// The hour of the day with its part: 9.5 at half past nine.
  func hours(_ date: Date) -> Double {
    let parts = calendar.dateComponents([.hour, .minute], from: date)
    return Double(parts.hour ?? 0) + Double(parts.minute ?? 0) / 60
  }
  /// A day as a view writes it.
  func key(_ date: Date) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return "\(parts.year ?? 0)-\(two(parts.month))-\(two(parts.day))"
  }

  private func two(_ number: Int?) -> String {
    let number = number ?? 0
    return number < 10 ? "0\(number)" : "\(number)"
  }

  /// "9 February"
  func day(_ date: Date) -> String { date.formatted(style.day().month(.wide)) }
  /// "9 Feb"
  func shortDay(_ date: Date) -> String { date.formatted(style.day().month(.abbreviated)) }
  func weekday(_ date: Date) -> String { date.formatted(style.weekday(.abbreviated)) }

  /// A stamp in one short word for an axis, a row or the rail of a timeline.
  func short(_ stamp: Stamp) -> String {
    if let minute = stamp.minute {
      if let date = stamp.date { return time(date) }
      return time(minute)
    }
    return stamp.date.map(shortDay) ?? stamp.words
  }

  /// A stamp said in full: "9 February", "9 February, 14:30".
  func long(_ stamp: Stamp) -> String {
    guard let date = stamp.date else { return stamp.minute.map(time) ?? stamp.words }
    return stamp.minute == nil ? day(date) : "\(day(date)), \(time(date))"
  }

  /// "Today", "Tomorrow", "Yesterday" or "Fri 5 Mar"; the time where it is today.
  func near(_ stamp: Stamp) -> String {
    guard let date = stamp.date else { return short(stamp) }
    let from = calendar.startOfDay(for: now)
    switch calendar.dateComponents([.day], from: from, to: calendar.startOfDay(for: date)).day {
    case 0: return stamp.minute == nil ? KitWords.today : time(date)
    case 1: return KitWords.tomorrow
    case -1: return KitWords.yesterday
    default: return "\(weekday(date)) \(shortDay(date))"
    }
  }

  func wasDue(_ stamp: Stamp) -> String {
    guard let date = stamp.date else { return KitWords.wasDue(on: short(stamp)) }
    if calendar.isDate(date, inSameDayAs: now) { return KitWords.wasDue(at: time(date)) }
    return KitWords.wasDue(on: near(stamp))
  }
}
