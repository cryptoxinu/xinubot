import Foundation
import OSLog
import Synchronization

/// Where the push service of the system finds this app. The key that seals what is sent there is the pairing's.
public struct PushRegistration: Sendable, Equatable {
  public let token: String
  public let environment: String
  public let topic: String

  public init(token: String, environment: String, topic: String) {
    self.token = token
    self.environment = environment
    self.topic = topic
  }
}

public enum NoticePermission: Sendable { case notAsked, allowed, refused }

public struct Notice: Sendable, Equatable {
  public enum Level: Sendable { case passive, active, timeSensitive }

  /// The card or the thread it is about. A pushed notice and one of this device with the same id are one notice: the
  /// later takes the place of the earlier.
  public let id: String
  public let title: String
  public let body: String
  /// A local still image, only for an immediate notice with previews.
  public let picture: Data?
  /// The row of the table of categories, which has its actions.
  public let category: String?
  public let level: Level
  /// With the sound of the system. A reminder that nobody hears is none.
  public let rings: Bool
  /// Where a tap leads in the app.
  public let url: URL?
  /// Notices of one talk stand together.
  public let group: String?
  /// What its actions are about.
  public let actionId: String?
  /// Also over the app itself when that is in front, for nobody sits before it.
  public let comesOverApp: Bool
  /// Of one that this device sets by itself: how new the list was that it comes from, as the daemon counts.
  public let version: Int?
  /// An answer of the owner that nothing else could keep. A tap on the notice sends it.
  public let unsent: UnsentReply?

  public init(
    id: String, title: String, body: String, category: String? = nil, level: Level = .active,
    rings: Bool = false, url: URL? = nil, group: String? = nil, actionId: String? = nil,
    comesOverApp: Bool = false, version: Int? = nil, picture: Data? = nil,
    unsent: UnsentReply? = nil
  ) {
    self.id = id
    self.title = title
    self.body = body
    self.picture = picture
    self.category = category
    self.level = level
    self.rings = rings
    self.url = url
    self.group = group
    self.actionId = actionId
    self.comesOverApp = comesOverApp
    self.version = version
    self.unsent = unsent
  }

  /// All that a notice says while the owner has not switched its words on (S2). The daemon and a push that cannot be
  /// opened have the same two lines.
  public static let plainTitle = "Xinu Bot"
  public static let plainBody = "Open the app to see it"
  /// So begin the ids of the timers that the owner started in a view.
  public static let timers = "timer:"
}

public enum NoticeError: Error { case placeNotAllowed }

/// A notice that this device has set by itself for a time or a place, whether it waits or has come.
public struct OwnNotice: Sendable, Equatable {
  public let id: String
  public let url: URL?
  public let version: Int?
  /// It has come and still stands on the screen.
  public let hasRung: Bool
  /// Only a pending preview needs a replacement. Never carry its original words back to the app.
  let plain: Notice?
  let time: NoticeTime?

  public init(id: String, url: URL?, version: Int?, hasRung: Bool) {
    self.id = id
    self.url = url
    self.version = version
    self.hasRung = hasRung
    plain = nil
    time = nil
  }

  public init(pending notice: Notice, at time: NoticeTime?) {
    id = notice.id
    url = notice.url
    version = notice.version
    hasRung = false
    self.time = time
    if notice.title == Notice.plainTitle, notice.body == Notice.plainBody, notice.picture == nil {
      plain = nil
    } else {
      plain = Notice(
        id: notice.id, title: Notice.plainTitle, body: Notice.plainBody, category: notice.category,
        level: notice.level, rings: notice.rings, url: notice.url, group: notice.group,
        actionId: notice.actionId, comesOverApp: notice.comesOverApp, version: notice.version)
    }
  }
}

/// When a notice of this device comes.
public enum NoticeTime: Sendable, Equatable {
  case at(Date)
  /// When the clock of this device shows it, in whichever zone the device is by then: year, month, day, hour, minute.
  case clock(DateComponents)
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

/// Words that the owner typed into a notice and that could neither be sent nor kept. The system keeps them with the notice.
public struct UnsentReply: Codable, Sendable, Equatable {
  /// The same at every try, so the Mac takes them once.
  public let id: UUID
  /// The button under which they were typed.
  public let action: String
  public let text: String

  public init(id: UUID, action: String, text: String) {
    (self.id, self.action, self.text) = (id, action, text)
  }
}

/// An action that the owner took on a notice.
public struct NoticeReply: Sendable, Equatable {
  /// What the owner typed into a notice, held by the notice that took its place.
  public let unsent: UnsentReply?

  /// The tap on the notice itself.
  public static let open = "open"
  /// What the notice says while the answer has not left this device. It names nothing, as it can stand on a locked one.
  public static let waits = "Your answer has not reached your Mac. Open the app to send it."

  public let notice: String
  public let category: String
  public let action: String
  public let text: String?
  /// What the notice led to. Of a push only what was in its box, which nobody but the daemon can fill.
  public let url: URL?
  public let actionId: String?
  /// What the notice said, for one of this device that takes its place. It says no more than the owner lets it.
  public let title: String?
  public let body: String?

  public init(
    notice: String, category: String, action: String, text: String? = nil, url: URL? = nil,
    actionId: String? = nil, title: String? = nil, body: String? = nil,
    unsent: UnsentReply? = nil
  ) {
    self.unsent = unsent
    self.notice = notice
    self.category = category
    self.action = action
    self.text = text
    self.url = url
    self.actionId = actionId
    self.title = title
    self.body = body
  }
}

public protocol Notifier: Sendable {
  /// Nil where notices are local, and before the owner allowed them.
  func register() async throws -> PushRegistration?
  /// The pairing is over: no push shall find this device any more.
  func unregister() async
  func permission() async -> NoticePermission
  /// The question of the system, which comes once. Returns whether notices are allowed.
  func askPermission() async -> Bool
  /// Now. It takes the place of one with the same id, a scheduled one included.
  func show(_ notice: Notice) async
  /// Prepare the preview after any system lookups and again on each delivery attempt.
  func show(preparing notice: @Sendable () -> Notice) async
  /// The same at a time or a place. Throws when the system does not take it.
  func schedule(_ notice: Notice, _ time: NoticeTime) async throws
  func withdraw(_ ids: [String]) async
  func delivered() async -> [String]
  /// Those that were scheduled and did not come yet.
  func pending() async -> [String]
  /// Those that this device set by itself. What was pushed, and what was shown at once, is none of them.
  func own() async -> [OwnNotice]
  func setBadge(_ count: Int) async
  func set(categories: [NoticeCategory]) async
  /// What the owner answered on notices, also before anybody listened. One listener at a time.
  func replies() -> AsyncStream<NoticeReply>
  /// All that a reply asked for is done, and the system may put the app to sleep again.
  func finished(_ reply: NoticeReply)
}

/// There is one notification center per app, even for an answer that arrives without a workspace.
/// Keep a read and the resulting change together across suspensions. Take one turn per replacement
/// so an answer need not wait for the entire list.
@MainActor public struct PendingNoticeChange {
  private static var busy = false
  private static var waiting: [CheckedContinuation<Void, Never>] = []
  static var waitingCount: Int { waiting.count }

  public let notifier: any Notifier

  public static func perform<Result>(
    on notifier: any Notifier, _ work: @MainActor (PendingNoticeChange) async throws -> Result
  ) async rethrows -> Result {
    if busy {
      await withCheckedContinuation { waiting.append($0) }
    } else {
      busy = true
    }
    defer {
      if waiting.isEmpty { busy = false } else { waiting.removeFirst().resume() }
    }
    return try await work(PendingNoticeChange(notifier: notifier))
  }

  /// Snoozing again reuses the very same id with a different deadline. Read it in this turn.
  public func hidePreview(for id: String) async {
    guard let current = await notifier.own().first(where: { !$0.hasRung && $0.id == id }),
      let plain = current.plain
    else { return }
    if let time = current.time {
      do {
        try await notifier.schedule(plain, time)
        return
      } catch {
        Logger(subsystem: "xinu-bot", category: "notices").error(
          "a pending notice could not be replaced without its preview")
      }
    }
    await notifier.withdraw([id])
  }
}

extension Notifier {
  public func show(preparing notice: @Sendable () -> Notice) async { await show(notice()) }
  public func own() async -> [OwnNotice] { [] }

  /// Replace in place, even offline. A notice may have rung or been answered while another was
  /// being replaced. If the system refuses a replacement, don't leave the private one pending.
  public func hidePreviews(forPending prefix: String) async {
    let previews = await own().filter { !$0.hasRung && $0.id.hasPrefix(prefix) && $0.plain != nil }
    for old in previews {
      await PendingNoticeChange.perform(on: self) { await $0.hidePreview(for: old.id) }
    }
  }

  /// Those of them that this device set by itself from a list that is older than `version`. One from a newer list is right,
  /// however late this word comes, and so is what the daemon sent under the same id.
  public func withdraw(_ ids: [String], setBefore version: Int) async {
    await PendingNoticeChange.perform(on: self) { _ in
      let old = await own().filter { ids.contains($0.id) && ($0.version ?? 0) < version }
      if !old.isEmpty { await withdraw(old.map(\.id)) }
    }
  }
  public func unregister() async {}
  public func permission() async -> NoticePermission { .allowed }
  public func askPermission() async -> Bool { true }
  public func finished(_ reply: NoticeReply) {}
}

/// Keeps the answers until somebody takes them, for the app can be locked when one comes.
public final class NoticeReplies: Sendable {
  private struct State {
    var waiting: [NoticeReply] = []
    var listener: (id: Int, AsyncStream<NoticeReply>.Continuation)?
    var count = 0
    var open: [(reply: NoticeReply, waiter: CheckedContinuation<Void, Never>)] = []
  }
  private let state = Mutex(State())

  public init() {}

  /// Adds it and returns when it is finished, or at the limit: the system ends the app when this returns late.
  public func carry(_ reply: NoticeReply, atMost limit: Duration) async {
    let watch = Task {
      try? await Task.sleep(for: limit)
      finish(reply)
    }
    await withCheckedContinuation { waiter in
      state.withLock { $0.open.append((reply, waiter)) }
      add(reply)
    }
    watch.cancel()
  }

  public func finish(_ reply: NoticeReply) {
    let done = state.withLock { state in
      defer { state.open.removeAll { $0.reply == reply } }
      return state.open.filter { $0.reply == reply }
    }
    for entry in done { entry.waiter.resume() }
  }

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
