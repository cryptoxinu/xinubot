import Foundation
import SwiftUI
import XinuProtocol

/// The time that is left until a moment that a stat names.
struct Countdown: Equatable {
  let until: Date
  /// A day without a time counts in days.
  let isDay: Bool

  init?(_ text: String?, _ clock: Clock) {
    guard let text else { return nil }
    let stamp = clock.stamp(text)
    if let date = stamp.date {
      (until, isDay) = (date, stamp.isDay)
    } else if let minute = stamp.minute,
      let date = clock.calendar.date(byAdding: .minute, value: minute, to: clock.today)
    {
      (until, isDay) = (date, false)
    } else {
      return nil
    }
  }

  /// "3 days", "2 d 4 h", "4 h 15", "12:05", or nil once it is over.
  func left(_ clock: Clock) -> String? {
    if isDay {
      let days = clock.calendar.dateComponents([.day], from: clock.today, to: until).day ?? 0
      return days < 0 ? nil : days == 0 ? KitWords.today : KitWords.days(days)
    }
    let seconds = until.timeIntervalSince(clock.now).rounded(.up)
    guard seconds > 0 else { return nil }
    if seconds < Self.hour { return Self.clockFace(Rules.whole(seconds)) }
    let minutes = Rules.whole((seconds / 60).rounded(.up))
    guard minutes >= 2 * 24 * 60 else { return Rules.saySpan(Double(minutes)) }
    let hours = minutes / 60
    return "\(hours / 24) d \(hours % 24) h"
  }

  /// Under a value that is not a time: "3 days left", "Today", "Over".
  func note(_ clock: Clock) -> String {
    guard let left = left(clock) else { return KitWords.over }
    return left == KitWords.today ? left : KitWords.left(left)
  }

  /// In whole words, for VoiceOver: "4 hours, 15 minutes left".
  func spoken(_ clock: Clock) -> String {
    if isDay || left(clock) == nil { return note(clock) }
    let seconds = max(until.timeIntervalSince(clock.now), 0)
    let style = Duration.UnitsFormatStyle(
      allowedUnits: seconds < 60 ? [.seconds] : [.days, .hours, .minutes], width: .wide,
      maximumUnitCount: 2
    ).locale(clock.locale)
    return KitWords.left(Duration.seconds(seconds.rounded(.up)).formatted(style))
  }

  private static let hour = 3600.0

  private static func clockFace(_ seconds: Int) -> String {
    "\(seconds / 60):\(String(format: "%02d", seconds % 60))"
  }
}

/// When a countdown is drawn anew: at every minute, in its last hour at every second, and never after its end or while
/// nobody sees it.
struct CountdownTicks: TimelineSchedule {
  let until: Date
  let isSeen: Bool

  func entries(from start: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
    let (until, isSeen) = (until, isSeen)
    var next: Date? = start
    return AnyIterator {
      guard let now = next else { return nil }
      let left = until.timeIntervalSince(now)
      if !isSeen || left <= 0 {
        next = nil
      } else {
        let step: Double = left > 3600 || mode == .lowFrequency ? 60 : 1
        // On the beat of the end, so that "0:00" comes when it is over.
        let part = left.truncatingRemainder(dividingBy: step)
        next = now.addingTimeInterval(part > 0.001 ? part : step)
      }
      return now
    }
  }
}

/// Gives a part the moment again and again while it is seen.
struct Ticking<Content: View>: View {
  let countdown: Countdown
  let clock: Clock
  @ViewBuilder let content: (Clock) -> Content
  @Environment(\.kitNow) private var fixed
  @State private var isSeen = true

  var body: some View {
    if fixed != nil {
      content(clock)
    } else {
      TimelineView(CountdownTicks(until: countdown.until, isSeen: isSeen)) { tick in
        content(clock.at(tick.date))
      }
      .onAppear { isSeen = true }
      .onDisappear { isSeen = false }
      .onScrollVisibilityChange(threshold: 0.01) { isSeen = $0 }
    }
  }
}
