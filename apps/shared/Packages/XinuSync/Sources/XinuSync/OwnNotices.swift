import Foundation
import XinuPlatform
import XinuProtocol
import XinuStore

/// The notices that this device sets for itself, so that they come without a push and without a network. There are three
/// at most: the system holds 64 for an app, and most of those belong to the reminders.
struct OwnNotices: Sendable {
  static let prefix = "own."
  static let quietId = prefix + "quiet-host"
  static let buildId = prefix + "build"
  static let unsentId = prefix + "unsent"
  /// So long after the last contact, when the Mac did not say when it will be back.
  static let longestQuiet: TimeInterval = 26 * 60 * 60
  /// So long after the moment that it did name (R-332).
  static let grace: TimeInterval = 10 * 60
  static let buildLead: TimeInterval = 14 * 24 * 60 * 60
  static let unsentPause: TimeInterval = 15 * 60
  /// A contact that moves the notice by less than this is not worth a word to the system.
  private static let step: TimeInterval = 60

  let notifier: any Notifier
  /// Whether the owner wants words on this device. Without them every notice has the same two lines (S2).
  let showsWords: @Sendable () -> Bool

  private func notice(_ id: String, _ words: String, _ link: AppLink) -> Notice {
    Notice(
      id: id, title: Notice.plainTitle, body: showsWords() ? words : Notice.plainBody,
      url: link.url)
  }

  static func quiet(after contact: Date, nextExpected: Date?) -> Date {
    let latest = contact + longestQuiet
    guard let nextExpected, nextExpected > contact else { return latest }
    return min(latest, nextExpected + grace)
  }

  /// Every verified contact moves it. Returns the time it is set for.
  func contact(at contact: Date, nextExpected: Date?, isSetFor before: Date?) async -> Date? {
    let time = Self.quiet(after: contact, nextExpected: nextExpected)
    if let before, abs(before.timeIntervalSince(time)) < Self.step { return before }
    let since = contact.formatted(date: .abbreviated, time: .shortened)
    let words =
      "Your Mac has been quiet since \(since). It may be waiting for you to log in after a restart."
    do {
      try await notifier.schedule(notice(Self.quietId, words, .mac), .at(time))
      return time
    } catch { return nil }
  }

  /// The Mac works on whether this app is open or not, but only at what has reached it. Set as soon as something waits
  /// here, for the owner may close the app for good in the next moment, and taken back when it has gone.
  func unsent(_ waits: Bool, now: Date) async {
    guard waits else { return await notifier.withdraw([Self.unsentId]) }
    let words =
      "What you last wrote has not left this device yet. Open the app, and it goes by itself."
    try? await notifier.schedule(
      notice(Self.unsentId, words, .phone), .at(now + Self.unsentPause))
  }

  /// Once for each build. When the daemon says the same, its card is there too and this one goes.
  func build(ends: Date?, now: Date) async {
    guard let ends else { return }
    let time = ends - Self.buildLead
    guard ends > now, await !notifier.delivered().contains(Self.buildId) else { return }
    let day = ends.formatted(date: .long, time: .omitted)
    let words =
      "This version of the app stops working on \(day). Install the newer one before then."
    try? await notifier.schedule(
      notice(Self.buildId, words, .phone), .at(max(time, now + Self.step)))
  }
}
