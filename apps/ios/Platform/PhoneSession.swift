import LocalAuthentication
import UIKit
import XinuPlatform

/// What the system says about the app and the lock of the phone.
final class PhoneSession: SessionGuard {
  let events: AsyncStream<SessionEvent>
  /// Set once and only read again at the end.
  nonisolated(unsafe) private let observers: [any NSObjectProtocol]
  private let watching: Task<Void, Never>

  @MainActor init() {
    let (events, continuation) = AsyncStream<SessionEvent>.makeStream()
    self.events = events
    let names: [(Notification.Name, SessionEvent)] = [
      (UIApplication.willResignActiveNotification, .inactive),
      (UIApplication.didEnterBackgroundNotification, .sleep),
      (UIApplication.didBecomeActiveNotification, .active),
      (UIApplication.protectedDataWillBecomeUnavailableNotification, .locked),
      (UIApplication.protectedDataDidBecomeAvailableNotification, .unlocked),
      // A keyboard has a window of its own, so its keys are no touches of this app.
      (UITextView.textDidChangeNotification, .input),
      (UITextField.textDidChangeNotification, .input),
    ]
    // Told on the spot and one after the other. With a task for each name "active" can overtake "inactive", and the
    // cover stays down.
    let center = NotificationCenter.default
    observers = names.map { name, event in
      center.addObserver(forName: name, object: nil, queue: nil) { _ in continuation.yield(event) }
    }
    watching = Task {
      let windows = center.notifications(named: UIWindow.didBecomeKeyNotification).map { _ in }
      for await _ in windows { Self.watchTouches { continuation.yield(.input) } }
    }
  }

  /// The windows of the app, each once. A window that is there already becomes the key one again.
  @MainActor private static func watchTouches(_ touched: @escaping () -> Void) {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }
    for window in windows
    where window.gestureRecognizers?.contains(where: { $0 is Touches }) != true {
      window.addGestureRecognizer(Touches(touched))
    }
  }

  deinit {
    watching.cancel()
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
  }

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

extension PhoneSession {
  /// The system gives about half a minute, once, and ends an app that does not give the time back.
  @MainActor func stayAwake(ended: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
    let app = UIApplication.shared
    var task = UIBackgroundTaskIdentifier.invalid
    let giveBack: @MainActor () -> Void = {
      guard task != .invalid else { return }
      app.endBackgroundTask(task)
      task = .invalid
    }
    task = app.beginBackgroundTask {
      MainActor.assumeIsolated {
        ended()
        giveBack()
      }
    }
    return giveBack
  }
}

/// Notes that a finger is there and takes no touch from anybody: it never recognises anything.
private final class Touches: UIGestureRecognizer {
  private let touched: () -> Void

  init(_ touched: @escaping () -> Void) {
    self.touched = touched
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesEnded = false
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    touched()
    state = .failed
  }

  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}
