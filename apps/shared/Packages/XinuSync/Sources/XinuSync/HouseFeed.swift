import Foundation
import XinuProtocol

/// What the stream says of the house. Nothing of it is kept: who was away reads the house anew.
public enum HouseNews: Sendable, Equatable {
  /// The link is live anew, and what was known before it may be old.
  case linked
  /// Something was done, or a part, a room, a link or a candidate came or went.
  case changed
  /// The owner has come back to the app, or the line has been quiet for longer than it ever is. What is shown may be
  /// old, without anything having said so.
  case doubtful
  /// What some parts are now, and when the daemon said so.
  case now(HouseNow, at: Millis?)
}

/// Passes on what the stream says of the house, in its order, to every screen that listens.
@MainActor
public final class HouseFeed {
  private var listeners: [UUID: AsyncStream<HouseNews>.Continuation] = [:]
  private var looks: [String: AsyncStream<HouseFrame>.Continuation] = [:]

  public init() {}

  public var news: AsyncStream<HouseNews> {
    let (stream, continuation) = AsyncStream.makeStream(of: HouseNews.self)
    let id = UUID()
    listeners[id] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.listeners[id] = nil }
    }
    return stream
  }

  public func say(_ news: HouseNews) {
    for listener in listeners.values { listener.yield(news) }
  }

  /// What the look with this id shows, until it is over. Of what a screen is too slow for, the oldest is left out: the
  /// end is always the newest.
  public func frames(of look: String) -> AsyncStream<HouseFrame> {
    let (stream, continuation) = AsyncStream.makeStream(
      of: HouseFrame.self, bufferingPolicy: .bufferingNewest(16))
    looks[look] = continuation
    continuation.onTermination = { [weak self] _ in
      Task { @MainActor in self?.looks[look] = nil }
    }
    return stream
  }

  /// A piece of a look that nobody listens to goes nowhere.
  public func show(_ frame: HouseFrame) {
    looks[frame.look]?.yield(frame)
    if frame.over != nil { looks[frame.look]?.finish() }
  }

  /// A new stream needs new taps, even when the device reconnects at once.
  public func endLooks() {
    for look in looks.values { look.finish() }
    looks.removeAll()
  }
}
