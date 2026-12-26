import SwiftUI

/// One press, judged by the times that its own events carry. An app that is busy hears of them late, and all at once: by
/// the time at which it gets to them, a long press would look like a short one.
struct Press: Equatable {
  enum Outcome { case tap, hold }

  /// So long is a hold, and so far may a finger wander on its place. A page begins to scroll at the same distance.
  static let held: TimeInterval = 0.4
  static let slack: CGFloat = 10

  /// In seconds since the system started, as every event has it.
  let downAt: TimeInterval
  let place: CGPoint

  func outcome(upAt: TimeInterval) -> Outcome { upAt - downAt < Self.held ? .tap : .hold }

  func isAway(at point: CGPoint) -> Bool {
    hypot(point.x - place.x, point.y - place.y) >= Self.slack
  }
}

/// Follows one press, the same way on the iPhone and on the Mac.
@MainActor final class PressWatch {
  var pressing: (Bool) -> Void = { _ in }
  private var press: Press?
  private var outcome: Press.Outcome?
  private var wait: Task<Void, Never>?

  /// `opens` is called when it has become a hold and is not over yet.
  func begins(_ new: Press, opens: @escaping @MainActor () -> Void) {
    clear()
    outcome = nil
    press = new
    pressing(true)
    wait = Task {
      guard await Self.isStillDown(since: new.downAt) else { return }
      outcome = .hold
      clear()
      opens()
    }
  }

  func isAway(at point: CGPoint) -> Bool { press?.isAway(at: point) ?? false }

  func ends(at time: TimeInterval) {
    if let press { outcome = press.outcome(upAt: time) }
    clear()
  }

  /// Nothing is pressed any more. What it was is still there to be taken.
  func clear() {
    wait?.cancel()
    wait = nil
    guard press != nil else { return }
    press = nil
    pressing(false)
  }

  /// What the press was, once.
  func take() -> Press.Outcome? {
    defer { outcome = nil }
    return outcome
  }

  /// Waits until a press from `downAt` on is a hold. Whoever wakes late was busy, and the end of the press may be among
  /// the events that wait, so those come first. False when the press is over.
  static func isStillDown(
    since downAt: TimeInterval,
    now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    sleep: @MainActor (TimeInterval) async throws -> Void = {
      try await Task.sleep(for: .seconds($0))
    }
  ) async -> Bool {
    var due = min(downAt, now()) + Press.held
    while true {
      do { try await sleep(max(0, due - now())) } catch { return false }
      if now() - due < late { return !Task.isCancelled }
      due = now() + late
    }
  }
  static let late: TimeInterval = 0.1
}

extension View {
  /// A tap acts and a hold opens. A press that was held never acts, however busy the app is, and one that moves away or
  /// becomes a scroll does nothing. For fingers and the pointer: what VoiceOver and the keys do is told beside it.
  public func onPress(
    tap: @escaping () -> Void, hold: @escaping () -> Void, pressing: @escaping (Bool) -> Void
  ) -> some View {
    gesture(PressGesture(tap: tap, hold: hold, pressing: pressing))
  }
}

private struct PressGesture {
  let tap: () -> Void
  let hold: () -> Void
  let pressing: (Bool) -> Void

  @MainActor func ended(_ watch: PressWatch) {
    switch watch.take() {
    case .tap: tap()
    case .hold: hold()
    case nil: break
    }
  }
}

#if canImport(UIKit)
  import UIKit
  import UIKit.UIGestureRecognizerSubclass

  extension PressGesture: UIGestureRecognizerRepresentable {
    func makeUIGestureRecognizer(context: Context) -> PressRecognizer {
      let recognizer = PressRecognizer(target: nil, action: nil)
      recognizer.watch.pressing = pressing
      return recognizer
    }
    func updateUIGestureRecognizer(_ recognizer: PressRecognizer, context: Context) {
      recognizer.watch.pressing = pressing
    }
    func handleUIGestureRecognizerAction(_ recognizer: PressRecognizer, context: Context) {
      ended(recognizer.watch)
    }
  }

  /// It says what the press was only when the system lets it: a scroll that takes the finger away ends it.
  final class PressRecognizer: UIGestureRecognizer {
    let watch = PressWatch()
    private weak var finger: UITouch?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesBegan(touches, with: event)
      for touch in touches {
        guard state == .possible, !isDown(besides: touch) else {
          ignore(touch, for: event)
          continue
        }
        // A finger on a page that glides stops it, and means nothing on it.
        guard !isPageMoving else {
          state = .failed
          return
        }
        finger = touch
        watch.begins(Press(downAt: touch.timestamp, place: touch.location(in: nil))) {
          [weak self] in self?.opens()
        }
      }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesMoved(touches, with: event)
      guard state == .possible, let finger, touches.contains(finger),
        watch.isAway(at: finger.location(in: nil))
      else { return }
      watch.clear()
      state = .failed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesEnded(touches, with: event)
      guard state != .failed, let finger, touches.contains(finger) else { return }
      watch.ends(at: finger.timestamp)
      state = .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
      super.touchesCancelled(touches, with: event)
      guard let finger, touches.contains(finger) else { return }
      isTakenAway()
    }

    override func reset() {
      super.reset()
      watch.clear()
      finger = nil
    }

    private func opens() {
      if state == .possible { state = .began }
    }

    private func isTakenAway() {
      watch.clear()
      switch state {
      case .possible: state = .failed
      case .began, .changed: state = .cancelled
      default: break
      }
    }

    private func isDown(besides touch: UITouch) -> Bool {
      guard let finger, finger !== touch else { return false }
      return finger.phase != .ended && finger.phase != .cancelled
    }

    private var isPageMoving: Bool {
      var above = view
      while let one = above {
        if let page = one as? UIScrollView, page.isDecelerating || page.isDragging { return true }
        above = one.superview
      }
      return false
    }
  }
#else
  import AppKit

  extension PressGesture: NSGestureRecognizerRepresentable {
    func makeNSGestureRecognizer(context: Context) -> PressRecognizer {
      let recognizer = PressRecognizer(target: nil, action: nil)
      recognizer.watch.pressing = pressing
      return recognizer
    }
    func updateNSGestureRecognizer(_ recognizer: PressRecognizer, context: Context) {
      recognizer.watch.pressing = pressing
    }
    func handleNSGestureRecognizerAction(_ recognizer: PressRecognizer, context: Context) {
      ended(recognizer.watch)
    }
  }

  final class PressRecognizer: NSGestureRecognizer {
    let watch = PressWatch()

    override func mouseDown(with event: NSEvent) {
      super.mouseDown(with: event)
      guard state == .possible else { return }
      watch.begins(Press(downAt: event.timestamp, place: event.locationInWindow)) {
        [weak self] in self?.opens()
      }
    }

    override func mouseDragged(with event: NSEvent) {
      super.mouseDragged(with: event)
      guard state == .possible, watch.isAway(at: event.locationInWindow) else { return }
      watch.clear()
      state = .failed
    }

    override func mouseUp(with event: NSEvent) {
      super.mouseUp(with: event)
      guard state != .failed else { return }
      watch.ends(at: event.timestamp)
      state = .ended
    }

    override func mouseCancelled(with event: NSEvent) {
      super.mouseCancelled(with: event)
      isTakenAway()
    }

    override func reset() {
      super.reset()
      watch.clear()
    }

    private func opens() {
      if state == .possible { state = .began }
    }

    private func isTakenAway() {
      watch.clear()
      switch state {
      case .possible: state = .failed
      case .began, .changed: state = .cancelled
      default: break
      }
    }
  }
#endif
