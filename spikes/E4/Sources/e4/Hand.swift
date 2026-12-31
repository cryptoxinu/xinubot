import AppKit
import Carbon.HIToolbox
import MacCore

/// Real input, as the host plays it into the guest: a pointer that moves, presses and lets go, and keys.
enum Hand {
  static func pause(_ seconds: Double) { usleep(UInt32(seconds * 1_000_000)) }

  private static func mouse(_ type: CGEventType, _ at: CGPoint, count: Int = 1) {
    let event = CGEvent(
      mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)
    event?.setIntegerValueField(.mouseEventClickState, value: Int64(count))
    event?.post(tap: .cghidEventTap)
    pause(0.03)
  }
  static func click(_ at: CGPoint, count: Int = 1) {
    mouse(.mouseMoved, at)
    for one in 1...count {
      mouse(.leftMouseDown, at, count: one)
      mouse(.leftMouseUp, at, count: one)
    }
  }
  static func drag(_ from: CGPoint, _ to: CGPoint) {
    mouse(.mouseMoved, from)
    mouse(.leftMouseDown, from)
    pause(0.2)
    for step in 1...20 {
      let part = Double(step) / 20
      mouse(
        .leftMouseDragged,
        CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part))
    }
    pause(0.4)
    mouse(.leftMouseUp, to)
  }
  static func scroll(_ at: CGPoint, by lines: Int32) {
    mouse(.mouseMoved, at)
    CGEvent(
      scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: -lines, wheel2: 0,
      wheel3: 0)?.post(tap: .cghidEventTap)
    pause(0.15)
  }
  static func key(_ code: Int, _ flags: CGEventFlags = []) {
    for isDown in [true, false] {
      let event = CGEvent(
        keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: isDown)
      event?.flags = flags
      event?.post(tap: .cghidEventTap)
      pause(0.03)
    }
    pause(0.1)
  }
}

extension InsideElement {
  var middle: CGPoint { CGPoint(x: x + width / 2, y: y + height / 2) }
  /// What somebody can use needs a name to be told apart by.
  var isControl: Bool {
    !["text", "heading", "image", "group", "list", "table", "toolbar", "web page", "cell", "sheet"]
      .contains(role)
  }
}
