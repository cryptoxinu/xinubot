import Foundation
import Observation
import XinuProtocol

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
    /// Only for this talk. Nil: for the one on the screen.
    var thread: ThreadId?
    /// Said already, right after the name of the bot.
    var words = ""
    /// The words only stand in the field, and nobody listens.
    var isDraft = false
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
  /// The owner called the bot of this talk by its name, and may have said more.
  public func startLive(in thread: ThreadId, saying words: String, at now: Date = Date()) {
    wish = Wish(at: now, onlyStarts: true, isLive: true, thread: thread, words: words)
  }
  /// Somebody said the name of this bot and seems to have asked it for nothing. The owner sees what it was.
  public func write(_ words: String, in thread: ThreadId, at now: Date = Date()) {
    wish = Wish(at: now, onlyStarts: true, thread: thread, words: words, isDraft: true)
  }
  public func startOrStopLive(at now: Date = Date()) {
    wish = Wish(at: now, onlyStarts: false, isLive: true)
  }
  public func startOrStop(at now: Date = Date()) { wish = Wish(at: now, onlyStarts: false) }

  /// Gives it once, to the talk that is on the screen. One that is for another talk waits for that.
  func take(in thread: ThreadId? = nil, at now: Date = Date()) -> Wish? {
    if let meant = wish?.thread, meant != thread { return nil }
    defer { wish = nil }
    guard let wish,
      now.timeIntervalSince(wish.at) < (wish.onlyStarts ? Self.holds : Self.holdsMenu)
    else { return nil }
    return wish
  }
}
