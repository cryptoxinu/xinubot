import UIKit

/// The time that the system gives the app behind the lock, or right after the owner left it.
@MainActor
final class AwakeTime {
  private var id = UIBackgroundTaskIdentifier.invalid

  init(_ name: String) {
    id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in self?.end() }
  }

  func end() {
    guard id != .invalid else { return }
    UIApplication.shared.endBackgroundTask(id)
    id = .invalid
  }
}
