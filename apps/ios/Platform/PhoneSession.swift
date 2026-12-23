import LocalAuthentication
import UIKit
import XinuPlatform

/// What the system says about the app and the lock of the phone.
final class PhoneSession: SessionGuard {
  let events: AsyncStream<SessionEvent>
  private let watching: [Task<Void, Never>]

  @MainActor init() {
    let (events, continuation) = AsyncStream<SessionEvent>.makeStream()
    self.events = events
    let names: [(Notification.Name, SessionEvent)] = [
      (UIApplication.willResignActiveNotification, .inactive),
      (UIApplication.didEnterBackgroundNotification, .sleep),
      (UIApplication.didBecomeActiveNotification, .active),
      (UIApplication.protectedDataWillBecomeUnavailableNotification, .locked),
      (UIApplication.protectedDataDidBecomeAvailableNotification, .unlocked),
    ]
    watching = names.map { name, event in
      let notices = NotificationCenter.default.notifications(named: name).map { _ in event }
      return Task { for await event in notices { continuation.yield(event) } }
    }
  }

  deinit { for task in watching { task.cancel() } }

  /// Face ID, or the passcode of the phone when the face is not recognised. It opens the app and signs nothing.
  func authenticateOwner(reason: String) async -> Bool {
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
      #if DEBUG && targetEnvironment(simulator)
        return true
      #else
        return false
      #endif
    }
    return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason))
      ?? false
  }
}
