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
      // A keyboard has a window of its own, so its keys are no touches of this app.
      (UITextView.textDidChangeNotification, .input),
      (UITextField.textDidChangeNotification, .input),
    ]
    watching =
      names.map { name, event in
        let notices = NotificationCenter.default.notifications(named: name).map { _ in event }
        return Task { for await event in notices { continuation.yield(event) } }
      } + [
        Task {
          let windows = NotificationCenter.default
            .notifications(named: UIWindow.didBecomeKeyNotification).map { _ in }
          for await _ in windows { Self.watchTouches { continuation.yield(.input) } }
        }
      ]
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
