import Foundation
import Synchronization

public struct PushRegistration: Sendable, Equatable {
  public let token: String
  public let environment: String
  public let topic: String
  public let pushKey: String

  public init(token: String, environment: String, topic: String, pushKey: String) {
    self.token = token
    self.environment = environment
    self.topic = topic
    self.pushKey = pushKey
  }
}

public struct Notice: Sendable, Equatable {
  public enum Level: Sendable { case passive, active, timeSensitive }

  /// The card or the thread it is about. A pushed notice and one of this device with the same id are one notice: the
  /// later takes the place of the earlier.
  public let id: String
  public let title: String
  public let body: String
  /// The row of the table of categories, which has its actions.
  public let category: String?
  public let level: Level

  public init(
    id: String, title: String, body: String, category: String? = nil, level: Level = .active
  ) {
    self.id = id
    self.title = title
    self.body = body
    self.category = category
    self.level = level
  }
}

public enum NoticeError: Error { case placeNotAllowed }

/// When a notice of this device comes.
public enum NoticeTime: Sendable, Equatable {
  case at(Date)
  /// In metres around a point. Refused with `placeNotAllowed` while the owner has not let the app know the place of the
  /// device; who schedules the first one asks for that.
  case region(latitude: Double, longitude: Double, radius: Double, entering: Bool)
}

public struct NoticeCategory: Sendable, Equatable {
  public struct Action: Sendable, Equatable {
    public let id: String
    public let title: String
    public let needsUnlock: Bool
    /// The owner types into the notice itself.
    public let takesText: Bool

    public init(id: String, title: String, needsUnlock: Bool, takesText: Bool = false) {
      self.id = id
      self.title = title
      self.needsUnlock = needsUnlock
      self.takesText = takesText
    }
  }

  public let id: String
  public let actions: [Action]

  public init(id: String, actions: [Action]) {
    self.id = id
    self.actions = actions
  }
}

/// An action that the owner took on a notice.
public struct NoticeReply: Sendable, Equatable {
  public let notice: String
  public let category: String
  public let action: String
  public let text: String?

  public init(notice: String, category: String, action: String, text: String? = nil) {
    self.notice = notice
    self.category = category
    self.action = action
    self.text = text
  }
}

public protocol Notifier: Sendable {
  /// Nil where notices are local.
  func register() async throws -> PushRegistration?
  /// Now. It takes the place of one with the same id, a scheduled one included.
  func show(_ notice: Notice) async
  /// The same at a time or a place. Throws when the system does not take it.
  func schedule(_ notice: Notice, _ time: NoticeTime) async throws
  func withdraw(_ ids: [String]) async
  func delivered() async -> [String]
  /// Those that were scheduled and did not come yet.
  func pending() async -> [String]
  func setBadge(_ count: Int) async
  func set(categories: [NoticeCategory]) async
  /// What the owner answered on notices, also before anybody listened. One listener at a time.
  func replies() -> AsyncStream<NoticeReply>
}

/// Keeps the answers until somebody takes them, for the app can be locked when one comes.
public final class NoticeReplies: Sendable {
  private struct State {
    var waiting: [NoticeReply] = []
    var listener: (id: Int, AsyncStream<NoticeReply>.Continuation)?
    var count = 0
  }
  private let state = Mutex(State())

  public init() {}

  public func add(_ reply: NoticeReply) {
    state.withLock {
      if let listener = $0.listener { listener.1.yield(reply) } else { $0.waiting.append(reply) }
    }
  }

  public func stream() -> AsyncStream<NoticeReply> {
    let (stream, continuation) = AsyncStream<NoticeReply>.makeStream()
    let id = state.withLock { state in
      state.count += 1
      state.listener = (state.count, continuation)
      for reply in state.waiting { continuation.yield(reply) }
      state.waiting = []
      return state.count
    }
    continuation.onTermination = { [weak self] _ in
      self?.state.withLock { if $0.listener?.id == id { $0.listener = nil } }
    }
    return stream
  }
}
