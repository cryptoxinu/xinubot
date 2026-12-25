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
}
