import AppKit
import LocalAuthentication
import XinuPlatform

/// What the system says about sleep and the lock of this Mac. A window that is merely behind another stays as it is.
final class MacSession: SessionGuard {
  let events: AsyncStream<SessionEvent>
  private let watching: [Task<Void, Never>]

  @MainActor init(
    workspace: NotificationCenter = NSWorkspace.shared.notificationCenter,
    lock: NotificationCenter = DistributedNotificationCenter.default()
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
    ]
    watching = names.map { center, name, event in
      let notices = center.notifications(named: name).map { _ in event }
      return Task { for await event in notices { continuation.yield(event) } }
    }
  }

  deinit { for task in watching { task.cancel() } }

  /// Touch ID, a watch or the password of the account. It opens the app and signs nothing.
  func authenticateOwner(reason: String) async -> Bool {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
    return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason))
      ?? false
  }
}
