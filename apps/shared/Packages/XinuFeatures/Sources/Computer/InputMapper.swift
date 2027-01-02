import CoreGraphics
import XinuCompat
import XinuProtocol

/// Makes the events of the computer from what the owner does on its picture (rule 25 of L54). Two fingers belong to the
/// picture itself and send nothing.
struct InputMapper: Equatable {
  var port = Viewport()
  private var isDown = false

  mutating func events(for touch: PadTouch) -> [InputEvent] {
    switch touch {
    case .tap(let point): return click(point, .left)
    case .secondTap(let point): return click(point, .right)
    case .scroll(let point, let way):
      guard let at = port.pixel(point) else { return [] }
      // The page goes with the finger, so what is seen moves the other way.
      return [
        .scroll(
          InputScroll(
            x: at.x, y: at.y, dx: -way.width / port.scale, dy: -way.height / port.scale))
      ]
    case .drag(.down, let point):
      guard !isDown, let at = port.pixel(point) else { return [] }
      isDown = true
      return [pointer(.down, at)]
    case .drag(let phase, let point):
      // One that began beside the picture moves nothing on it.
      guard isDown, let at = port.pixel(point, isHeld: true) else { return [] }
      if phase == .up { isDown = false }
      return [pointer(phase == .up ? .up : .move, at)]
    case .hover(let point):
      return port.pixel(point).map { [pointer(.move, $0)] } ?? []
    case .pinch(let change, let point):
      port.pinch(by: change, at: point)
      return []
    case .slide(let way):
      port.slide(by: way)
      return []
    case .key(let code, let isShifted): return Self.press(code, isShifted: isShifted)
    case .text(let text): return text.isEmpty ? [] : [.text(InputText(text: text))]
    }
  }

  /// Control has ended, so nothing is held any more.
  mutating func letGo() { isDown = false }

  private func click(_ point: CGPoint, _ button: InputPointer.Button) -> [InputEvent] {
    guard let at = port.pixel(point) else { return [] }
    return [pointer(.down, at, button), pointer(.up, at, button)]
  }

  private func pointer(
    _ phase: InputPointer.Phase, _ at: CGPoint, _ button: InputPointer.Button = .left
  ) -> InputEvent {
    .pointer(
      InputPointer(phase: phase, x: at.x, y: at.y, button: phase == .move ? nil : button))
  }

  static func press(_ code: String, isShifted: Bool = false) -> [InputEvent] {
    let key = { (code: String, down: Bool) in InputEvent.key(InputKey(code: code, down: down)) }
    let own = [key(code, true), key(code, false)]
    return isShifted ? [key("ShiftLeft", true)] + own + [key("ShiftLeft", false)] : own
  }
}

/// What was done in the field for typing, as keys and text. The field shows what was typed since the last tap, and the
/// computer gets only what changed.
enum TypedDiff {
  static func events(from old: String, to new: String) -> [InputEvent] {
    let same = zip(old, new).prefix { $0 == $1 }.count
    let gone = old.count - same
    let added = String(new.dropFirst(same))
    return (0..<gone).flatMap { _ in InputMapper.press("Backspace") }
      + (added.isEmpty ? [] : [.text(InputText(text: added))])
  }
}
