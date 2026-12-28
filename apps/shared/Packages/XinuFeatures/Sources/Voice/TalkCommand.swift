import Foundation
import Observation

/// "Start or Stop Talking" from the menu of the Mac, and "Start Talking" from the system. A locked app hears it once the
/// owner has opened it.
@MainActor @Observable
public final class TalkCommand {
  public static let shared = TalkCommand()

  struct Wish: Equatable, Identifiable {
    let id = UUID()
    let at: Date
    /// It starts, and ends nothing that goes on already.
    let onlyStarts: Bool
    /// A live talk, and not one message.
    var isLive = false
  }

  private(set) var wish: Wish?
  /// Whoever opens the app later than this has forgotten that they wanted to talk.
  static let holds: TimeInterval = 120
  /// "Start or Stop" is for the talk on the screen, and means nothing any more when there is none.
  static let holdsMenu: TimeInterval = 2

  init() {}

  public func start(at now: Date = Date()) { wish = Wish(at: now, onlyStarts: true) }
  public func startLive(at now: Date = Date()) {
    wish = Wish(at: now, onlyStarts: true, isLive: true)
  }
  public func startOrStopLive(at now: Date = Date()) {
    wish = Wish(at: now, onlyStarts: false, isLive: true)
  }
  public func startOrStop(at now: Date = Date()) { wish = Wish(at: now, onlyStarts: false) }

  /// Gives it once, to the talk that is on the screen.
  func take(at now: Date = Date()) -> Wish? {
    defer { wish = nil }
    guard let wish,
      now.timeIntervalSince(wish.at) < (wish.onlyStarts ? Self.holds : Self.holdsMenu)
    else { return nil }
    return wish
  }
}
