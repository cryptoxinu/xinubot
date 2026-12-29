import Foundation

/// A program of the guest, as the guest names it.
public struct InsideProgram: Codable, Equatable, Sendable {
  /// Its bundle id.
  public var id: String
  public var name: String
  public var isRunning: Bool

  public init(id: String, name: String, isRunning: Bool) {
    self.id = id
    self.name = name
    self.isRunning = isRunning
  }
}

/// One thing in a window: a control, a line of text, a row. Places are points of the guest's screen, from its top left corner.
public struct InsideElement: Codable, Equatable, Sendable {
  public enum State: String, Codable, CaseIterable, Sendable {
    case focused, disabled, selected, expanded, checked, editable
    /// A field for a password. It never comes with a value.
    case secret
  }

  /// Its number in the sight that it stands in, and in no other.
  public var ref: Int
  public var role: String
  public var label: String
  public var value: String?
  public var states: [State]
  /// How deep it lies in what is shown.
  public var depth: Int
  public var x: Double
  public var y: Double
  public var width: Double
  public var height: Double

  public init(
    ref: Int, role: String, label: String, value: String? = nil, states: [State] = [],
    depth: Int = 0, x: Double, y: Double, width: Double, height: Double
  ) {
    self.ref = ref
    self.role = role
    self.label = label
    self.value = value
    self.states = states
    self.depth = depth
    self.x = x
    self.y = y
    self.width = width
    self.height = height
  }

  var hasPlace: Bool { [x, y, width, height].allSatisfy(\.isFinite) }
}

/// What the window in front holds, read as text and not as a picture.
public struct InsideSight: Codable, Equatable, Sendable {
  public static let mostElements = 300
  public static let mostPrograms = 300
  public static let longestLabel = 300
  public static let longestValue = 4000

  /// Another one for each. Only the elements of the last one can be aimed at.
  public var number: Int
  public var app: InsideProgram?
  public var window: String
  public var elements: [InsideElement]
  /// There was more than fits.
  public var isCut: Bool
  public var picture: Data?
  /// Filled by the VM host from the frame used for confirmation.
  public var regionDigest: String?

  public init(
    number: Int, app: InsideProgram?, window: String, elements: [InsideElement], isCut: Bool
  ) {
    self.number = number
    self.app = app
    self.window = window
    self.elements = elements
    self.isCut = isCut
  }
}

/// Where a step goes, looked up again right before it. Without an element nobody can say what lies there.
public struct InsideAim: Codable, Equatable, Sendable {
  public var element: InsideElement?
  /// The program in front, and its window.
  public var app: String?
  public var window: String

  public init(element: InsideElement?, app: String?, window: String) {
    self.element = element
    self.app = app
    self.window = window
  }
}

/// What a bot does with the hands that the host gives it. Everything here goes in as the owner's own touch does.
public struct BotAct: Codable, Equatable, Sendable {
  public enum Doing: Codable, Equatable, Sendable {
    case click(Touch.Button, count: Int)
    case hover
    case scroll(dx: Double, dy: Double)
    case drag(toX: Double, toY: Double)
    /// `replaces`: what stands in the field goes first.
    case text(String, replaces: Bool)
    /// Names of keys as the web calls them. All but the last are held.
    case keys([String])
  }
  /// The element that the bot has read. It has to be the same still, by its role and its label.
  public struct Named: Codable, Equatable, Sendable {
    public var sight: Int
    public var ref: Int
    public var role: String
    public var label: String

    public init(sight: Int, ref: Int, role: String, label: String) {
      self.sight = sight
      self.ref = ref
      self.role = role
      self.label = label
    }
  }
  public enum Target: Codable, Equatable, Sendable {
    case element(Named)
    case point(x: Double, y: Double)
  }

  /// Nil: wherever the keyboard is.
  public var target: Target?
  public var doing: Doing
  public var sight: Int?
  public var toRef: Int?
  public var until: Int?
  public var approved: InsideSight?
  public var regionDigest: String?

  public init(target: Target?, doing: Doing, sight: Int? = nil) {
    self.sight = sight
    self.target = target
    self.doing = doing
  }
}

/// What a bot asks of its Mac. All of it ends when the owner takes that Mac.
public enum BotAsk: Codable, Equatable, Sendable {
  case sight
  case confirm(sight: Int, ref: Int?, x: Double? = nil, y: Double? = nil)
  case programs
  case launch(id: String)
  case act(BotAct)
}

extension InsideElement {
  public static let regionWidth = 720.0
  public static let regionHeight = 400.0
  public func near(_ item: InsideElement) -> Bool {
    let centerX = x + width / 2
    let centerY = y + height / 2
    return item.x < centerX + Self.regionWidth / 2
      && item.x + item.width > centerX - Self.regionWidth / 2
      && item.y < centerY + Self.regionHeight / 2
      && item.y + item.height > centerY - Self.regionHeight / 2
  }
}

extension InsideSight {
  /// The look still names the same control. Fields can move, but neither their contents nor
  /// the nearby visible words may change. Focus is checked separately for keyboard input.
  public func matches(_ live: InsideSight) -> Bool {
    guard number == live.number, app == live.app, window == live.window, isCut == live.isCut,
      elements.count == live.elements.count
    else { return false }
    return zip(elements, live.elements).allSatisfy { old, now in
      old.role == now.role && old.label == now.label && old.value == now.value
        && old.states.filter { $0 != .focused } == now.states.filter { $0 != .focused }
    }
  }
}
