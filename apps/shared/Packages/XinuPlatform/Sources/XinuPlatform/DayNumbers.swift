import Foundation

/// What is read of Apple Health, one value for each day, and nothing else of it (R-642).
public enum DayNumber: String, CaseIterable, Sendable { case steps, sleep, pulse, training }

/// Without a value Health has none for that day.
public struct DayValue: Equatable, Sendable {
  public let day: String
  public let value: Int?

  public init(day: String, value: Int?) {
    self.day = day
    self.value = value
  }
}

/// The owner's own numbers, added up here: no single measurement comes out of it.
public protocol DayNumbers: Sendable {
  /// Whether the system has shown its sheet for all of these. What was answered there it tells no app.
  func wasAsked(for numbers: [DayNumber]) async -> Bool
  /// Shows the sheet of the system.
  func ask(for numbers: [DayNumber]) async throws
  /// Throws when nothing can be read now, as on a locked phone. A day that the owner did not open to this app is left
  /// out: it is not known, which is something else than none.
  func read(_ number: DayNumber, of days: [CalendarDay]) async throws -> [DayValue]
}

/// A day where the owner is. With a change of the clocks it has 23 or 25 hours.
public struct CalendarDay: Equatable, Sendable {
  /// 2027-01-19
  public let name: String
  public let time: DateInterval
  /// From six in the evening to six in the evening: a night belongs to the day on which the owner wakes.
  public let night: DateInterval

  /// The last days up to now, the oldest first.
  public static func last(_ count: Int, until now: Date, in zone: TimeZone) -> [CalendarDay] {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let starts = (0...count).reversed().compactMap { back in
      calendar.date(byAdding: .day, value: 1 - back, to: now).map(calendar.startOfDay)
    }
    let evenings = starts.map {
      calendar.date(bySettingHour: Self.evening, minute: 0, second: 0, of: $0) ?? $0
    }
    let dayBefore = starts.first.flatMap { calendar.date(byAdding: .day, value: -1, to: $0) }
    let eveningBefore = dayBefore.flatMap {
      calendar.date(bySettingHour: Self.evening, minute: 0, second: 0, of: $0)
    }
    return zip(starts, starts.dropFirst()).enumerated().compactMap { index, day in
      guard let before = index == 0 ? eveningBefore : evenings[index - 1] else { return nil }
      let parts = calendar.dateComponents([.year, .month, .day], from: day.0)
      guard let year = parts.year, let month = parts.month, let date = parts.day else { return nil }
      return CalendarDay(
        name: String(format: "%04d-%02d-%02d", year, month, date),
        time: DateInterval(start: day.0, end: day.1),
        night: DateInterval(start: before, end: evenings[index]))
    }
  }
  private static let evening = 18
}

extension DateInterval {
  /// The minutes in it that at least one of these covers. A watch and a phone can both have written the same night.
  public func minutes(coveredBy spans: [DateInterval]) -> Int {
    let mine = spans.compactMap { $0.intersection(with: self) }.sorted { $0.start < $1.start }
    var (seconds, end) = (0.0, start)
    for span in mine where span.end > end {
      seconds += span.end.timeIntervalSince(max(span.start, end))
      end = span.end
    }
    return Int((seconds / 60).rounded())
  }
}
