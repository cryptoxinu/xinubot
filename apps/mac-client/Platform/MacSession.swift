import AppKit
import LocalAuthentication
import XinuPlatform

/// What the system says about sleep and the lock of this Mac. A window that is merely behind another stays as it is.
final class MacSession: SessionGuard {
  let events: AsyncStream<SessionEvent>
  /// Each with the centre that it belongs to. Nothing changes them after `init`.
  nonisolated(unsafe) private let watching: [(NotificationCenter, any NSObjectProtocol)]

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
    // On the spot, not in a task of its own: a wake must not overtake its sleep.
    watching = names.map { center, name, event in
      let observer = center.addObserver(forName: name, object: nil, queue: nil) { _ in
        continuation.yield(event)
      }
      return (center, observer)
    }
  }

  deinit { for (center, observer) in watching { center.removeObserver(observer) } }

  /// Touch ID, a watch or the password of the account. It opens the app and signs nothing.
  func authenticateOwner(reason: String) async -> Bool {
    let context = LAContext()
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { return false }
    return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason))
      ?? false
  }
}
