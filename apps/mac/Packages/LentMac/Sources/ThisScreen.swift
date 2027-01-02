import AppKit
import ApplicationServices
import MacCore
import ScreenCaptureKit

/// The main screen of this Mac. One program is drawn alone, on black, where it stands on the screen, so that a place in the
/// picture is the same place on the screen.
@MainActor public final class ThisScreen: LentScreen {
  private var awake: (any NSObjectProtocol)?
  private var watching: [(center: NotificationCenter, token: any NSObjectProtocol)] = []

  public init() {}

  public var size: ScreenSize {
    let bounds = CGDisplayBounds(CGMainDisplayID())
    return ScreenSize(width: bounds.width, height: bounds.height)
  }
  public var isLocked: Bool {
    let now = CGSessionCopyCurrentDictionary() as? [String: Any]
    // Another account may have the screen, and then it is not this one's to lend.
    return now == nil || now?["CGSSessionScreenIsLocked"] as? Bool == true
      || now?["kCGSSessionOnConsoleKey"] as? Bool == false
  }
  public var maySee: Bool { CGPreflightScreenCaptureAccess() }

  public func begin(locked: @escaping @MainActor () -> Void) {
    end()
    awake = ProcessInfo.processInfo.beginActivity(
      options: [.idleDisplaySleepDisabled, .userInitiated], reason: "A bot works on this Mac")
    let left: [(NotificationCenter, Notification.Name)] = [
      (DistributedNotificationCenter.default(), .init("com.apple.screenIsLocked")),
      (NSWorkspace.shared.notificationCenter, NSWorkspace.sessionDidResignActiveNotification),
      (NSWorkspace.shared.notificationCenter, NSWorkspace.willSleepNotification),
    ]
    watching = left.map { center, name in
      let token = center.addObserver(forName: name, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { locked() }
      }
      return (center, token)
    }
  }
  public func end() {
    if let awake { ProcessInfo.processInfo.endActivity(awake) }
    awake = nil
    for one in watching { one.center.removeObserver(one.token) }
    watching = []
  }

  public func draw(_ sees: Loan.Sees, never: NeverLent, longest: Int) async -> CGImage? {
    guard
      let there = try? await SCShareableContent.excludingDesktopWindows(
        false, onScreenWindowsOnly: true),
      let display = there.displays.first(where: { $0.displayID == CGMainDisplayID() })
    else { return nil }
    let filter: SCContentFilter
    switch sees {
    case .program:
      let shown = there.applications.filter { never.allows($0.bundleIdentifier, in: sees) }
      guard !shown.isEmpty else { return nil }
      filter = SCContentFilter(display: display, including: shown, exceptingWindows: [])
    case .screen:
      let hidden = there.applications.filter { never.contains($0.bundleIdentifier) }
      filter = SCContentFilter(
        display: display, excludingApplications: hidden, exceptingWindows: [])
    }
    let how = SCStreamConfiguration()
    let whole = (Double(filter.contentRect.width), Double(filter.contentRect.height))
    let pixels = Double(filter.pointPixelScale)
    let scale = min(pixels, Double(longest) / max(whole.0, whole.1, 1))
    how.width = max(1, Int((whole.0 * scale).rounded()))
    how.height = max(1, Int((whole.1 * scale).rounded()))
    how.showsCursor = false
    how.backgroundColor = .black
    return try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: how)
  }
}

/// What macOS has to allow before a program or the screen can be lent.
public enum LentPermissions {
  /// macOS asks the owner for what is missing, once each, and shows them the place afterwards.
  @MainActor public static func ask() {
    if !AXIsProcessTrusted() {
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    } else if !CGPreflightScreenCaptureAccess() {
      _ = CGRequestScreenCaptureAccess()
    }
  }
}
