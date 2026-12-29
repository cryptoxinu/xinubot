#if DEBUG
  import Foundation
  import XinuPlatform
  import XinuSync

  /// Days that nobody has lived.
  enum DemoHealth {
    static func days(until now: Date) -> [DayNumber: [String: Int]] {
      let days = CalendarDay.last(HealthDays.sentDays, until: now, in: .current).map(\.name)
      let made = { (value: (Int) -> Int) in
        Dictionary(uniqueKeysWithValues: days.enumerated().map { ($1, value($0)) })
      }
      return [
        .steps: made { 6_000 + $0 * 137 % 4_000 }, .sleep: made { 400 + $0 * 13 % 90 },
        .pulse: made { 56 + $0 % 5 }, .training: made { $0 % 3 == 0 ? 45 : 0 }.filter { $1 > 0 },
      ]
    }
  }
#endif
