import AppKit
import LocalAuthentication
import Synchronization
import XinuPlatform

/// What the system says about sleep, the lock of this Mac, and whether the owner is with this app. A window that is
/// merely behind another stays as it is.
final class MacSession: SessionGuard {
  /// Keys, clicks and the wheel come many times in a second, and one word of them is enough.
  private static let inputStep: TimeInterval = 1

  let events: AsyncStream<SessionEvent>
  /// Each with the centre that it belongs to. Nothing changes them after `init`.
  nonisolated(unsafe) private let watching: [(NotificationCenter, any NSObjectProtocol)]

  @MainActor init(
    workspace: NotificationCenter = NSWorkspace.shared.notificationCenter,
    lock: NotificationCenter = DistributedNotificationCenter.default(),
    app: NotificationCenter = .default,
    isInFront: @escaping @Sendable () -> Bool = MacSession.isInFront,
    isSeen: @escaping @Sendable () -> Bool = MacSession.isSeen,
    input: @MainActor (@escaping @Sendable () -> Void) -> Void = MacSession.watchInput
  ) {
    let (events, continuation) = AsyncStream<SessionEvent>.makeStream()
    self.events = events
    let names: [(NotificationCenter, Notification.Name, SessionEvent)] = [
      (workspace, NSWorkspace.willSleepNotification, .sleep),
      (workspace, NSWorkspace.didWakeNotification, .wake),
      (workspace, NSWorkspace.sessionDidResignActiveNotification, .locked),
      (workspace, NSWorkspace.sessionDidBecomeActiveNotification, .unlocked),
      (lock, Notification.Name("com.apple.screenIsLocked"), .locked),
      (lock, Notification.Name("com.apple.screenIsUnlocked"), .unlocked),
      (app, NSApplication.didBecomeActiveNotification, .active),
      (app, NSApplication.didResignActiveNotification, .behind),
    ]
    let isLocked = Mutex(false)
    // On the spot, not in a task of its own: a wake must not overtake its sleep.
    let say = { @Sendable (event: SessionEvent) in
      isLocked.withLock { isLocked in
        if event == .locked { isLocked = true }
        if event == .unlocked { isLocked = false }
        // Behind the lock of the Mac nobody can answer the question of the app.
        if event == .active, isLocked { return }
        continuation.yield(event)
        // An app that was in front all the while is not told that it is so again.
        if [.wake, .unlocked].contains(event), !isLocked, isInFront() {
          continuation.yield(.active)
        }
      }
    }
    let sight = app.addObserver(
      forName: NSApplication.didChangeOcclusionStateNotification, object: nil, queue: nil
    ) { _ in say(isSeen() ? .seen : .hidden) }
    watching =
      [(app, sight)]
      + names.map { center, name, event in
        (center, center.addObserver(forName: name, object: nil, queue: nil) { _ in say(event) })
      }
    let last = Mutex(Date.distantPast)
    input {
      let isNew = last.withLock { last in
        let now = Date()
        guard abs(now.timeIntervalSince(last)) >= Self.inputStep else { return false }
        last = now
        return true
      }
      if isNew { continuation.yield(.input) }
    }
  }

  deinit { for (center, observer) in watching { center.removeObserver(observer) } }

  /// The system tells all of these on the main thread.
  private static let isInFront: @Sendable () -> Bool = {
    Thread.isMainThread && MainActor.assumeIsolated { NSApplication.shared.isActive }
  }

  /// Some part of a window can be seen: not all are put away or lie whole under the windows of others.
  private static let isSeen: @Sendable () -> Bool = {
    Thread.isMainThread
      && MainActor.assumeIsolated { NSApplication.shared.occlusionState.contains(.visible) }
  }

  /// What the owner does in the windows of this app, and in no other. It stays for as long as the app runs.
  @MainActor private static func watchInput(_ touched: @escaping @Sendable () -> Void) {
    let kinds: NSEvent.EventTypeMask = [.keyDown, .leftMouseDown, .rightMouseDown, .scrollWheel]
    _ = NSEvent.addLocalMonitorForEvents(matching: kinds) { event in
      touched()
      return event
    }
  }

  /// Touch ID, a watch or the password of the account. It opens the app and signs nothing.
  func authenticateOwner(reason: String) async -> Bool {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
    let isOwner = try? await context.evaluatePolicy(
      .deviceOwnerAuthentication, localizedReason: SystemPrompt.afterName(reason))
    return isOwner ?? false
  }
}
