import Foundation
import XinuProtocol

/// When something was, as a tile says it: the hour today, and the day when it was earlier.
public struct HouseTime: Sendable {
  let now: Date
  let calendar: Calendar

  public init(now: Date, calendar: Calendar = .autoupdatingCurrent) {
    self.now = now
    self.calendar = calendar
  }

  /// "14:02", "yesterday", "Monday", "3 Dec".
  func words(_ time: Millis) -> String {
    let date = Date(timeIntervalSince1970: Double(time) / 1000)
    var style = Date.FormatStyle(
      locale: calendar.locale ?? .autoupdatingCurrent, calendar: calendar,
      timeZone: calendar.timeZone)
    if calendar.isDate(date, inSameDayAs: now) {
      style = style.hour().minute()
      return date.formatted(style)
    }
    let days = calendar.dateComponents(
      [.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)
    ).day
    return switch days ?? 0 {
    case 1: "yesterday"
    case 2...6: date.formatted(style.weekday(.wide))
    default: date.formatted(style.day().month(.abbreviated))
    }
  }

  /// Inside a sentence: "at 14:02", "yesterday", "on Monday".
  func at(_ time: Millis) -> String {
    let words = words(time)
    if calendar.isDate(Date(timeIntervalSince1970: Double(time) / 1000), inSameDayAs: now) {
      return "at \(words)"
    }
    return words == "yesterday" ? words : "on \(words)"
  }
}
