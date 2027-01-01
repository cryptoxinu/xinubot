import AppKit
import CoreGraphics
import MacCore
import Synchronization

/// Whether somebody is at this Mac: any key, click or scroll that is not ours, and a mouse that is really moved. It runs on a
/// thread of its own, so that a busy app does not hold it up.
final class HandWatch: @unchecked Sendable {
  /// What we post ourselves carries this.
  static let mark: Int64 = 0x7869_6e75
  /// In points. A table that shakes moves a mouse too.
  static let realMove = 5.0
  static let moveCounts: Duration = .seconds(1)
  /// The hand that has just pressed "Let it go on" leaves the mouse.
  static let leaves: Duration = .seconds(3)

  struct State {
    var isTouched = false
    var moved = 0.0
    var movedAt = ContinuousClock.now
    var movesCountFrom = ContinuousClock.now

    /// True: this was the touch.
    mutating func hears(_ kind: Kind, at now: ContinuousClock.Instant) -> Bool {
      guard !isTouched else { return false }
      if case .move(let points) = kind {
        guard now >= movesCountFrom else { return false }
        if now - movedAt > HandWatch.moveCounts { moved = 0 }
        (moved, movedAt) = (moved + points, now)
        guard moved >= HandWatch.realMove else { return false }
      }
      isTouched = true
      return true
    }
  }
  enum Kind {
    case press
    case move(Double)
  }

  private let state = Mutex(State())
  private let touched: @Sendable () -> Void
  /// Set before the thread begins, and never again.
  private var tap: CFMachPort?

  var isTouched: Bool { state.withLock { $0.isTouched } }

  private init(_ touched: @escaping @Sendable () -> Void) { self.touched = touched }

  /// Nil: macOS does not allow it.
  static func begin(_ touched: @escaping @Sendable () -> Void) -> HandWatch? {
    let watch = HandWatch(touched)
    let kinds: [CGEventType] = [
      .keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel,
      .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
    ]
    let mask = kinds.reduce(CGEventMask(0)) { $0 | (1 << CGEventMask($1.rawValue)) }
    guard
      let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
        eventsOfInterest: mask,
        callback: { _, type, event, watch in
          if let watch {
            Unmanaged<HandWatch>.fromOpaque(watch).takeUnretainedValue().hears(type, event)
          }
          return Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(watch).toOpaque())
    else { return nil }
    watch.tap = tap
    // The thread keeps the watch for as long as the tap calls it.
    let thread = Thread {
      let source = CFMachPortCreateRunLoopSource(nil, watch.tap, 0)
      CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
      while watch.tap.map(CFMachPortIsValid) == true { CFRunLoopRunInMode(.defaultMode, 1, false) }
    }
    thread.name = "xinu.lent.hand"
    thread.qualityOfService = .userInteractive
    thread.start()
    return watch
  }

  /// The thread ends within a second.
  func end() { if let tap { CFMachPortInvalidate(tap) } }
  func letGoOn() {
    state.withLock { state in
      state = State()
      state.movesCountFrom = ContinuousClock.now + Self.leaves
    }
  }

  private func hears(_ type: CGEventType, _ event: CGEvent) {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      // Nobody knows what came meanwhile, and so somebody may be here.
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      return hears(.press)
    }
    guard event.getIntegerValueField(.eventSourceUserData) != Self.mark else { return }
    switch type {
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
      let (dx, dy) = (
        event.getIntegerValueField(.mouseEventDeltaX), event.getIntegerValueField(.mouseEventDeltaY)
      )
      hears(.move(Double(abs(dx) + abs(dy))))
    default: hears(.press)
    }
  }
  private func hears(_ kind: Kind) {
    if state.withLock({ $0.hears(kind, at: ContinuousClock.now) }) { touched() }
  }
}

/// The mouse and the keyboard of this Mac, as if a hand were at them.
@MainActor public final class ThisInput: LentInput {
  private var watch: HandWatch?
  private let source = CGEventSource(stateID: .privateState)
  private var pressed = (at: ScreenPoint(x: 0, y: 0), when: ContinuousClock.now, count: 0)

  public init() {}

  public func begin(touched: @escaping @MainActor () -> Void) -> Bool {
    end()
    source?.userData = HandWatch.mark
    // The hands of whoever sits here count all the time, also right after one of ours.
    source?.localEventsSuppressionInterval = 0
    watch = HandWatch.begin { Task { @MainActor in touched() } }
    return watch != nil
  }
  public var isTouched: Bool { watch?.isTouched ?? false }
  public func letGoOn() { watch?.letGoOn() }
  public func end() {
    watch?.end()
    watch = nil
  }

  public func take(_ step: ScreenStep) {
    switch step {
    case .move(let at, let holding):
      let kind: CGEventType =
        switch holding {
        case nil: .mouseMoved
        case .left: .leftMouseDragged
        case .right: .rightMouseDragged
        }
      post(mouse(kind, at, holding ?? .left))
    case .button(let button, let isDown, let at):
      if isDown { counts(at) }
      let kind: CGEventType =
        button == .left
        ? (isDown ? .leftMouseDown : .leftMouseUp) : (isDown ? .rightMouseDown : .rightMouseUp)
      let event = mouse(kind, at, button)
      event?.setIntegerValueField(.mouseEventClickState, value: Int64(pressed.count))
      post(event)
    case .wheel(let dx, let dy):
      post(
        CGEvent(
          scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
          wheel1: Self.wheel(dy), wheel2: Self.wheel(dx), wheel3: 0))
    case .key(let code, let isDown, let text, let held):
      let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: isDown)
      event?.flags = Self.flags(held)
      // By the letter, as this Mac may have another keyboard. With Command held the key itself counts.
      if held.isSubset(of: .shift), let first = text.first, !first.isNewline, first != "\t" {
        Self.write(text, in: event)
      }
      post(event)
    case .modifier(let code, let held):
      let event = CGEvent(
        keyboardEventSource: source, virtualKey: code, keyDown: !held.isEmpty)
      event?.type = .flagsChanged
      event?.flags = Self.flags(held)
      post(event)
    }
  }

  public func type(_ letter: Character) {
    // A break goes in with Shift, so that a field which sends at Return sends nothing.
    let code: CGKeyCode = letter.isNewline ? Keys.enter : letter == "\t" ? 48 : 0
    for isDown in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: isDown)
      event?.flags = letter.isNewline ? .maskShift : []
      if code == 0 { Self.write(String(letter), in: event) }
      post(event)
    }
  }

  private static func wheel(_ way: Double) -> Int32 { Int32(-max(-10_000, min(10_000, way))) }
  private static func write(_ text: String, in event: CGEvent?) {
    let units = Array(text.utf16)
    event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
  }
  private func mouse(
    _ kind: CGEventType, _ at: ScreenPoint, _ button: Touch.Button
  ) -> CGEvent? {
    CGEvent(
      mouseEventSource: source, mouseType: kind, mouseCursorPosition: CGPoint(x: at.x, y: at.y),
      mouseButton: button == .left ? .left : .right)
  }
  /// Two presses at one place within the time that the owner has set are a double click.
  private func counts(_ at: ScreenPoint) {
    let now = ContinuousClock.now
    let isNext =
      pressed.at == at && now - pressed.when < .seconds(NSEvent.doubleClickInterval)
      && pressed.count < 3
    pressed = (at, now, isNext ? pressed.count + 1 : 1)
  }
  private func post(_ event: CGEvent?) {
    event?.setIntegerValueField(.eventSourceUserData, value: HandWatch.mark)
    event?.post(tap: .cghidEventTap)
  }
  private static func flags(_ held: Modifiers) -> CGEventFlags {
    let all: [(Modifiers, CGEventFlags)] = [
      (.shift, .maskShift), (.control, .maskControl), (.option, .maskAlternate),
      (.command, .maskCommand),
    ]
    return all.reduce([]) { held.contains($1.0) ? $0.union($1.1) : $0 }
  }
}
