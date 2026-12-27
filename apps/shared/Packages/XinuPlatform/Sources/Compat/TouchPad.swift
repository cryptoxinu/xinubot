import SwiftUI

/// What a finger or the pointer does on a picture, in points from its top left corner.
public enum PadTouch: Equatable, Sendable {
  public enum Phase: Sendable { case down, move, up }

  case tap(CGPoint)
  /// Two fingers, or the other button.
  case secondTap(CGPoint)
  /// The page below goes this far with the finger.
  case scroll(at: CGPoint, by: CGSize)
  /// Held, and then moved.
  case drag(Phase, CGPoint)
  /// The pointer of a Mac, with no button down.
  case hover(CGPoint)
  /// Two fingers: the picture itself, and nothing on it.
  case pinch(by: CGFloat, at: CGPoint)
  case slide(CGSize)
  /// A key of a Mac by the name that the web has for it.
  case key(String, isShifted: Bool)
  case text(String)
}

/// Lies over a picture and tells what is done on it.
public struct TouchPad {
  private let takesKeys: Bool
  private let hear: (PadTouch) -> Void

  /// `takesKeys`: the keyboard of a Mac belongs to the picture, and to no field beside it.
  public init(takesKeys: Bool, _ hear: @escaping (PadTouch) -> Void) {
    self.takesKeys = takesKeys
    self.hear = hear
  }
}

#if canImport(UIKit)
  import UIKit

  extension TouchPad: UIViewRepresentable {
    public func makeUIView(context: Context) -> PadView { PadView() }
    public func updateUIView(_ view: PadView, context: Context) { view.hear = hear }
  }

  public final class PadView: UIView, UIGestureRecognizerDelegate {
    var hear: (PadTouch) -> Void = { _ in }
    private static let held: TimeInterval = 0.4

    init() {
      super.init(frame: .zero)
      isMultipleTouchEnabled = true
      let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
      let second = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
      second.numberOfTouchesRequired = 2
      let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
      hold.minimumPressDuration = Self.held
      let scroll = UIPanGestureRecognizer(target: self, action: #selector(scrolled))
      scroll.maximumNumberOfTouches = 1
      let slide = UIPanGestureRecognizer(target: self, action: #selector(slid))
      slide.minimumNumberOfTouches = 2
      let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
      for one in [tap, second, hold, scroll, slide, pinch] {
        one.delegate = self
        addGestureRecognizer(one)
      }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    @objc private func tapped(_ one: UITapGestureRecognizer) { hear(.tap(one.location(in: self))) }
    @objc private func tappedTwice(_ one: UITapGestureRecognizer) {
      hear(.secondTap(one.location(in: self)))
    }
    @objc private func held(_ one: UILongPressGestureRecognizer) {
      let place = one.location(in: self)
      switch one.state {
      case .began: hear(.drag(.down, place))
      case .changed: hear(.drag(.move, place))
      case .ended, .cancelled, .failed: hear(.drag(.up, place))
      default: break
      }
    }
    @objc private func scrolled(_ one: UIPanGestureRecognizer) {
      hear(.scroll(at: one.location(in: self), by: moved(one)))
    }
    @objc private func slid(_ one: UIPanGestureRecognizer) { hear(.slide(moved(one))) }
    @objc private func pinched(_ one: UIPinchGestureRecognizer) {
      hear(.pinch(by: one.scale, at: one.location(in: self)))
      one.scale = 1
    }
    private func moved(_ one: UIPanGestureRecognizer) -> CGSize {
      let way = one.translation(in: self)
      one.setTranslation(.zero, in: self)
      return CGSize(width: way.x, height: way.y)
    }

    /// Two fingers make the picture larger and move it at the same time.
    public func gestureRecognizer(
      _ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
      let areTwo = { (one: UIGestureRecognizer) in
        one is UIPinchGestureRecognizer
          || (one as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2
      }
      return areTwo(one) && areTwo(other)
    }
  }
#else
  import AppKit

  extension TouchPad: NSViewRepresentable {
    public func makeNSView(context: Context) -> PadView { PadView() }
    public func updateNSView(_ view: PadView, context: Context) {
      view.hear = hear
      view.takesKeys = takesKeys
    }
  }

  public final class PadView: NSView {
    var hear: (PadTouch) -> Void = { _ in }
    var takesKeys = false {
      didSet {
        guard takesKeys != oldValue else { return }
        if takesKeys {
          window?.makeFirstResponder(self)
        } else if window?.firstResponder === self {
          window?.makeFirstResponder(nil)
        }
      }
    }

    /// Keys that are no letters, by their number on every keyboard of a Mac.
    static let keys: [UInt16: String] = [
      36: "Enter", 76: "Enter", 48: "Tab", 53: "Escape", 51: "Backspace", 117: "Delete",
      123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp", 115: "Home",
      119: "End", 116: "PageUp", 121: "PageDown",
    ]

    public override var isFlipped: Bool { true }
    public override var acceptsFirstResponder: Bool { takesKeys }
    public override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }

    public override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if takesKeys { window?.makeFirstResponder(self) }
    }
    public override func updateTrackingAreas() {
      super.updateTrackingAreas()
      for area in trackingAreas { removeTrackingArea(area) }
      addTrackingArea(
        NSTrackingArea(
          rect: .zero, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    private func place(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }

    public override func mouseDown(with event: NSEvent) {
      if takesKeys { window?.makeFirstResponder(self) }
      hear(.drag(.down, place(event)))
    }
    public override func mouseDragged(with event: NSEvent) { hear(.drag(.move, place(event))) }
    public override func mouseUp(with event: NSEvent) { hear(.drag(.up, place(event))) }
    public override func mouseMoved(with event: NSEvent) { hear(.hover(place(event))) }
    public override func rightMouseDown(with event: NSEvent) {}
    public override func rightMouseUp(with event: NSEvent) { hear(.secondTap(place(event))) }
    public override func magnify(with event: NSEvent) {
      hear(.pinch(by: 1 + event.magnification, at: place(event)))
    }
    public override func scrollWheel(with event: NSEvent) {
      // A wheel counts lines, a trackpad points.
      let step: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 20
      let way = CGSize(
        width: event.scrollingDeltaX * step, height: event.scrollingDeltaY * step)
      if way != .zero { hear(.scroll(at: place(event), by: way)) }
    }

    /// With Command or Control a key belongs to this app and to the Mac.
    public override func keyDown(with event: NSEvent) {
      let held = event.modifierFlags
      guard held.isDisjoint(with: [.command, .control]) else { return super.keyDown(with: event) }
      if let code = Self.keys[event.keyCode] {
        hear(.key(code, isShifted: held.contains(.shift)))
      } else if let text = event.characters, !text.isEmpty,
        text.unicodeScalars.allSatisfy(Self.isText)
      {
        hear(.text(text))
      } else {
        super.keyDown(with: event)
      }
    }
    /// The keys for F1 and the like have signs of their own that no text holds.
    private static func isText(_ sign: Unicode.Scalar) -> Bool {
      sign.value >= 32 && sign.value != 127 && !(0xF700...0xF8FF).contains(sign.value)
    }
  }
#endif
