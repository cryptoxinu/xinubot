/// Keys that are held with another one.
public struct Modifiers: OptionSet, Hashable, Sendable {
  public let rawValue: Int
  public init(rawValue: Int) { self.rawValue = rawValue }
  public static let shift = Modifiers(rawValue: 1)
  public static let control = Modifiers(rawValue: 2)
  public static let option = Modifiers(rawValue: 4)
  public static let command = Modifiers(rawValue: 8)
}

public struct ScreenPoint: Equatable, Sendable {
  public var x: Double
  public var y: Double

  public init(x: Double, y: Double) {
    self.x = x
    self.y = y
  }
}

/// The screen that a step goes to, in points.
public struct ScreenSize: Equatable, Sendable {
  public var width: Double
  public var height: Double

  public init(width: Double, height: Double) {
    self.width = width
    self.height = height
  }
}

/// One thing that is done to a screen, from the top left corner of it.
public enum ScreenStep: Equatable, Sendable {
  /// `holding`: a button that is down meanwhile.
  case move(ScreenPoint, holding: Touch.Button?)
  case button(Touch.Button, isDown: Bool, ScreenPoint)
  /// Positive: what lies further down or to the right comes into sight.
  case wheel(dx: Double, dy: Double)
  case key(UInt16, isDown: Bool, text: String, Modifiers)
  /// The key of a modifier went down or up. The modifiers are those that are held afterwards.
  case modifier(UInt16, Modifiers)
}

/// The keys of a keyboard as it is sold in the United States, which is the one that the guest has.
public enum Keys {
  public struct Stroke: Equatable, Sendable {
    public let code: UInt16, text: String, isShifted: Bool
  }

  public static let enter: UInt16 = 36
  public static let leftBracket: UInt16 = 33
  public static let command: UInt16 = 55
  public static let shift: UInt16 = 56

  private static let plain: [Character: UInt16] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31,
    "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, " ": 49, "`": 50,
  ]
  private static let shifted: [Character: Character] = [
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9",
    ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",",
    ">": ".", "?": "/", "~": "`",
  ]
  private static let named: [String: UInt16] = [
    "Enter": enter, "NumpadEnter": 76, "Tab": 48, "Space": 49, "Backspace": 51, "Escape": 53,
    "Delete": 117, "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121, "ArrowLeft": 123,
    "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
  ]
  private static let signs: [String: Character] = [
    "Minus": "-", "Equal": "=", "BracketLeft": "[", "BracketRight": "]", "Backslash": "\\",
    "Semicolon": ";", "Quote": "'", "Comma": ",", "Period": ".", "Slash": "/", "Backquote": "`",
  ]
  /// The guest gets the left one for either.
  private static let modifiers: [String: (code: UInt16, flag: Modifiers)] = [
    "Shift": (shift, .shift), "Control": (59, .control), "Alt": (58, .option),
    "Meta": (command, .command),
  ]

  public static func modifier(_ name: String) -> (code: UInt16, flag: Modifiers)? {
    for side in ["Left", "Right"] where name.hasSuffix(side) {
      return modifiers[String(name.dropLast(side.count))]
    }
    return nil
  }

  /// By the name that the web gives a key.
  public static func key(_ name: String) -> (code: UInt16, letter: Character?)? {
    if let code = named[name] { return (code, nil) }
    var letter = signs[name]
    for group in ["Key", "Digit"] where name.hasPrefix(group) && name.count == group.count + 1 {
      letter = name.lowercased().last
    }
    guard let letter, let code = plain[letter] else { return nil }
    return (code, letter)
  }

  /// A break goes in with Shift, so that a field which sends at Return sends nothing (L60, rule 28). Nil: no key has it.
  public static func stroke(_ letter: Character) -> Stroke? {
    if letter.isNewline {
      // The other signs that end a line are no break of a text that was typed.
      return ["\n", "\r", "\r\n"].contains(letter)
        ? Stroke(code: enter, text: "\r", isShifted: true) : nil
    }
    if letter == "\t" { return Stroke(code: 48, text: "\t", isShifted: false) }
    if let code = plain[letter] {
      return Stroke(code: code, text: String(letter), isShifted: false)
    }
    if let below = shifted[letter], let code = plain[below] {
      return Stroke(code: code, text: String(letter), isShifted: true)
    }
    // Not `lowercased()` alone: a letter of another script may have one of ours for its small one.
    guard letter.isASCII, let small = letter.lowercased().first, let code = plain[small] else {
      return nil
    }
    return Stroke(code: code, text: String(letter), isShifted: true)
  }
}

/// What is held down on a screen, and what each thing that is done there is made of.
public struct Hands: Sendable {
  private var held: [(code: UInt16, flag: Modifiers)] = []
  private var keys: [UInt16] = []
  private var buttons: [Touch.Button] = []
  /// Where the pointer stands, whoever has moved it last.
  public private(set) var place: ScreenPoint?

  public init() {}

  private var modifiers: Modifiers { held.reduce([]) { $0.union($1.flag) } }

  /// Throws `invalid` for what is no place or no key, and `unsupported` for a text that has a character without a key. Then
  /// nothing of it is done.
  public mutating func steps(
    for touch: Touch, on screen: ScreenSize
  ) throws(DeskFault) -> [ScreenStep] {
    switch touch {
    case .pointer(let phase, let x, let y, let button):
      return pointer(phase, try Self.point(x, y, on: screen), button)
    case .scroll(let x, let y, let dx, let dy):
      let at = try Self.point(x, y, on: screen)
      guard dx.isFinite, dy.isFinite else { throw .invalid }
      place = at
      return [.move(at, holding: buttons.first), .wheel(dx: dx, dy: dy)]
    case .key(let name, let isDown): return try key(name, isDown)
    case .text(let text):
      var strokes: [Keys.Stroke] = []
      for letter in text {
        guard let stroke = Keys.stroke(letter) else { throw .unsupported }
        strokes.append(stroke)
      }
      // A letter with Command held would be an order.
      return liftModifiers() + strokes.flatMap { Self.press($0) }
    }
  }

  /// Lets go of every key and every button.
  public mutating func release() -> [ScreenStep] {
    let up = keys.map { ScreenStep.key($0, isDown: false, text: "", modifiers) }
    let at = place ?? ScreenPoint(x: 0, y: 0)
    let open = buttons.map { ScreenStep.button($0, isDown: false, at) }
    (keys, buttons) = ([], [])
    return up + liftModifiers() + open
  }

  private mutating func pointer(
    _ phase: Touch.Phase, _ at: ScreenPoint, _ button: Touch.Button
  ) -> [ScreenStep] {
    place = at
    switch phase {
    case .move: return [.move(at, holding: buttons.first)]
    case .down:
      guard !buttons.contains(button) else { return [] }
      let before = buttons.first
      buttons.append(button)
      return [.move(at, holding: before), .button(button, isDown: true, at)]
    case .up:
      guard buttons.contains(button) else { return [] }
      buttons.removeAll { $0 == button }
      return [.button(button, isDown: false, at)]
    }
  }

  private mutating func key(_ name: String, _ isDown: Bool) throws(DeskFault) -> [ScreenStep] {
    if let one = Keys.modifier(name) {
      let isHeld = held.contains { $0.code == one.code }
      guard isHeld != isDown else { return [] }
      if isDown { held.append(one) } else { held.removeAll { $0.code == one.code } }
      return [.modifier(one.code, modifiers)]
    }
    // A Mac has no such key. Command and the left bracket go back in a browser and in the Finder.
    if name == "BrowserBack" {
      guard isDown else { return [] }
      return liftModifiers() + [
        .modifier(Keys.command, .command),
        .key(Keys.leftBracket, isDown: true, text: "[", .command),
        .key(Keys.leftBracket, isDown: false, text: "[", .command), .modifier(Keys.command, []),
      ]
    }
    guard let (code, letter) = Keys.key(name) else { throw .invalid }
    if isDown {
      if !keys.contains(code) { keys.append(code) }
    } else {
      guard keys.contains(code) else { return [] }
      keys.removeAll { $0 == code }
    }
    return [.key(code, isDown: isDown, text: letter.map(String.init) ?? "", modifiers)]
  }

  /// Before a text, and before anything else that a held Command would make an order of.
  public mutating func liftModifiers() -> [ScreenStep] {
    var steps: [ScreenStep] = []
    while let last = held.popLast() { steps.append(.modifier(last.code, modifiers)) }
    return steps
  }

  private static func press(_ stroke: Keys.Stroke) -> [ScreenStep] {
    let with: Modifiers = stroke.isShifted ? .shift : []
    let own = [true, false].map {
      ScreenStep.key(stroke.code, isDown: $0, text: stroke.text, with)
    }
    return stroke.isShifted
      ? [.modifier(Keys.shift, .shift)] + own + [.modifier(Keys.shift, [])] : own
  }

  private static func point(
    _ x: Double, _ y: Double, on screen: ScreenSize
  ) throws(DeskFault) -> ScreenPoint {
    guard (0...screen.width).contains(x), (0...screen.height).contains(y) else { throw .invalid }
    return ScreenPoint(x: x, y: y)
  }
}

extension BotAct {
  static let mostKeys = 5

  /// The middle of what is seen of an element.
  public func place(as aim: InsideAim?, on screen: ScreenSize) -> ScreenPoint? {
    switch target {
    case nil: return nil
    case .point(let x, let y): return ScreenPoint(x: x, y: y)
    case .element:
      guard let one = aim?.element else { return nil }
      let (left, top) = (max(one.x, 0), max(one.y, 0))
      let (end, foot) = (
        min(one.x + one.width, screen.width), min(one.y + one.height, screen.height)
      )
      guard end > left, foot > top else { return nil }
      return ScreenPoint(x: (left + end) / 2, y: (top + foot) / 2)
    }
  }

  /// What a hand would do for it. `place`: where the target is now.
  public func touches(at place: ScreenPoint?) throws(DeskFault) -> [Touch] {
    // It was there, and nothing of it lies on the screen any more.
    if target != nil, place == nil { throw .conflict }
    let press = { (button: Touch.Button, at: ScreenPoint) -> [Touch] in
      [
        .pointer(phase: .down, x: at.x, y: at.y, button: button),
        .pointer(phase: .up, x: at.x, y: at.y, button: button),
      ]
    }
    switch doing {
    case .text(let text, let replaces):
      let goThere = place.map { press(.left, $0) } ?? []
      if replaces && text.isEmpty {
        return goThere + Self.chord(["MetaLeft", "KeyA"]) + Self.chord(["Backspace"])
      }
      return goThere + (replaces ? Self.chord(["MetaLeft", "KeyA"]) : []) + [.text(text)]
    case .keys(let names):
      guard (1...Self.mostKeys).contains(names.count) else { throw .invalid }
      return Self.chord(names)
    default: break
    }
    guard let place else { throw .invalid }
    let move = Touch.pointer(phase: .move, x: place.x, y: place.y, button: .left)
    switch doing {
    case .click(let button, let count):
      guard (1...3).contains(count) else { throw .invalid }
      // A button down already moves to its point before pressing.
      return (0..<count).flatMap { _ in press(button, place) }
    case .hover: return [move]
    case .scroll(let dx, let dy): return [.scroll(x: place.x, y: place.y, dx: dx, dy: dy)]
    case .drag(let toX, let toY):
      let half = (x: (place.x + toX) / 2, y: (place.y + toY) / 2)
      return [
        move, .pointer(phase: .down, x: place.x, y: place.y, button: .left),
        .pointer(phase: .move, x: half.x, y: half.y, button: .left),
        .pointer(phase: .move, x: toX, y: toY, button: .left),
        .pointer(phase: .up, x: toX, y: toY, button: .left),
      ]
    case .text, .keys: throw .invalid
    }
  }

  private static func chord(_ names: [String]) -> [Touch] {
    names.map { .key(code: $0, isDown: true) }
      + names.reversed().map { .key(code: $0, isDown: false) }
  }
}
