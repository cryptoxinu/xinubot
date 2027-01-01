import AppKit
import ApplicationServices

/// Whose each thing on this Mac is, as macOS would hand out a press or a key now.
public struct ThesePlaces: LentPlaces {
  public init() {}

  public func owner(x: Double, y: Double) -> String? {
    var found: AXUIElement?
    AXUIElementCopyElementAtPosition(
      AXUIElementCreateSystemWide(), Float(x), Float(y), &found)
    return found.flatMap(Self.program)
  }
  public func focus() -> String? {
    var found: AnyObject?
    let answer = AXUIElementCopyAttributeValue(
      AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString, &found)
    guard answer == .success, let found, CFGetTypeID(found) == AXUIElementGetTypeID() else {
      return nil
    }
    return Self.program(unsafeDowncast(found, to: AXUIElement.self))
  }
  public func front() -> String? { NSWorkspace.shared.frontmostApplication?.bundleIdentifier }

  private static func program(_ element: AXUIElement) -> String? {
    var process: pid_t = 0
    guard AXUIElementGetPid(element, &process) == .success else { return nil }
    return NSRunningApplication(processIdentifier: process)?.bundleIdentifier
  }
}
