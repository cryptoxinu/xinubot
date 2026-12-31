import Foundation

/// One capture of the guest's screen, by the number that the daemon gave it.
public struct ScreenLook: Codable, Equatable, Sendable {
  public var number: Int
  /// Of the packed picture, in pixels.
  public var maxEdge: Int
  public var fps: Double
  public var kbps: Int

  public init(number: Int, maxEdge: Int, fps: Double, kbps: Int) {
    self.number = number
    self.maxEdge = maxEdge
    self.fps = fps
    self.kbps = kbps
  }
}

/// One picture for one capture. `app` and `isSecret` are the guest's own word. Nil: nobody inside can say.
public struct ScreenPicture: Codable, Equatable, Sendable {
  public var look: Int
  /// A JPEG.
  public var data: Data
  public var app: String?
  public var isSecret: Bool?
  /// Where the owner's pointer stands, in points of the guest's screen.
  public var x: Double?
  public var y: Double?

  public init(
    look: Int, data: Data, app: String? = nil, isSecret: Bool? = nil, x: Double? = nil,
    y: Double? = nil
  ) {
    self.look = look
    self.data = data
    self.app = app
    self.isSecret = isSecret
    self.x = x
    self.y = y
  }
}

/// What the owner does there. Places are points of the guest's screen, from its top left corner.
public enum Touch: Codable, Equatable, Sendable {
  public enum Phase: String, Codable, Sendable { case down, move, up }
  public enum Button: String, Codable, Sendable { case left, right }

  case pointer(phase: Phase, x: Double, y: Double, button: Button)
  /// Positive: what lies further down or to the right comes into sight.
  case scroll(x: Double, y: Double, dx: Double, dy: Double)
  /// `code`: as the web calls the key.
  case key(code: String, isDown: Bool)
  case text(String)
}

/// Why something was not done.
public enum DeskFault: String, Codable, Error, Sendable {
  case unsupported, conflict, invalid, timeout, failed
  case unknown = "outcome_unknown"
  case notFound = "not_found"
  /// macOS inside does not let our helper read windows yet: the owner turns that on once.
  case permission
  /// A field for a password, which nobody but the owner fills in.
  case secret
  /// The owner has control, so nothing begins there.
  case owner = "owner_in_control"
  /// A limit was reached.
  case tooLarge = "too_large"
}

/// What the view and the one folder need of `xinu-vm`. Each has a number, and gets one answer.
public enum DeskAsk: Codable, Equatable, Sendable {
  /// Begins a capture, or changes one. The first picture comes at once, also of a still screen.
  case show(ScreenLook)
  /// The next picture comes although nothing has changed.
  case again(look: Int)
  case hide(look: Int)
  /// `gen`: the number of the control. One that is older than the last changes nothing.
  case freeze(gen: Int, isFrozen: Bool)
  case touch(Touch)
  case releaseAll
  /// Something that only a program inside knows or does.
  case inside(InsideAsk)
  /// The same for one file on its way, over a connection of its own, which goes with the file.
  case file(number: Int, ask: InsideAsk)
  case dropFile(number: Int)
  /// `gen`: the number of the control that the bot has seen. An older one is refused, and so is every one while the owner has it.
  case bot(gen: Int, ask: BotAsk)
  /// For the helper of the account for work (L60c).
  case work(WorkAsk)
  /// The same for one file on its way.
  case workFile(number: Int, ask: InsideAsk)
  case dropWorkFile(number: Int)
}

public enum DeskAnswer: Codable, Equatable, Sendable {
  case says(InsideSays)
  case refused(DeskFault)

  public static let done = DeskAnswer.says(.done)
}

/// What tells our helper at `LinkPort.desk` from any other program in the guest that has taken that port. The host makes it
/// and says it only at `LinkPort.helper`, where nobody but the helper listens.
public enum DeskValue {
  static let bytes = 32

  public static func new() -> String {
    var random = SystemRandomNumberGenerator()
    return (0..<bytes).map { _ in
      let byte = UInt8.random(in: .min ... .max, using: &random)
      return (byte < 16 ? "0" : "") + String(byte, radix: 16)
    }.joined()
  }
  public static func isOne(_ text: String) -> Bool {
    text.utf8.count == 2 * bytes
      && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
}

/// The first line of each connection to `LinkPort.desk`, and it comes from the helper. Before it is right the host writes
/// nothing there, as it could be a text of the owner's.
public struct InsideHello: Codable, Equatable, Sendable {
  public var desk: String
  public init(desk: String) { self.desk = desk }
}

/// What the guest's helper is asked at `LinkPort.desk`, one JSON object a line. The next one comes only after the answer.
public enum InsideAsk: Codable, Equatable, Sendable {
  /// Which app is in front, and whether a field for a secret has the focus.
  case front
  /// Whether something of the owner's is still there.
  case left
  /// Ends the apps that the owner opened.
  case closeOwnerItems
  /// Which apps were in front when the owner began, and now.
  case note
  /// Characters that no key of the host has. The end of the connection ends the typing: whoever took their hands away has
  /// closed it, and nothing more of the text may come after that.
  case type(String)
  case write(text: String, until: Int, field: BotAct.Named? = nil)
  case confirm(sight: Int, ref: Int?)
  /// What lies in `~/Xinu`, without what lies in folders there.
  case files
  /// Opens a plain file of the folder, never through a link. Then `next` until the last piece.
  case open(name: String)
  case next
  /// A new file of the folder. A name that is taken, as the disk compares, is a `conflict`, also when it is taken while the
  /// bytes come: nothing is replaced and no link is followed. It has its name only once size and digest are right, which is
  /// the answer to the last piece. When the connection ends before, nothing of it is left.
  case lay(name: String, bytes: Int, sha256: String)
  case piece(Data, isLast: Bool)
  /// The owner takes this Mac now, or has given it back. What runs at that moment is not theirs.
  case taken(Bool)
  /// What the window in front holds.
  case sight
  /// The element of the last sight, as it is now. Another one in its place is a `conflict`.
  case aim(sight: Int, ref: Int)
  case focus(sight: Int, ref: Int)
  /// One read of the approved form and hit at the input boundary.
  case check(BotAct)
  /// Whatever lies at this point.
  case under(x: Double, y: Double)
  case programs
  /// Starts a program or brings it to the front.
  case launch(id: String)
  /// At `LinkPort.work` alone.
  case work(WorkAsk)
}

/// One entry of `~/Xinu`, as the guest says it.
public struct InsideFile: Codable, Equatable, Sendable {
  public enum Kind: String, Codable, Sendable { case file, folder, link, other }
  public var name: String
  public var kind: Kind
  public var bytes: Int

  public init(name: String, kind: Kind, bytes: Int) {
    self.name = name
    self.kind = kind
    self.bytes = bytes
  }
}

/// A line of the guest's helper. Whatever owns the guest can write it: it is only ever shown, counted or refused.
public enum InsideSays: Codable, Equatable, Sendable {
  /// Bytes of a file in one line.
  public static let largestPiece = 256 * 1024
  /// With room for a piece in base64, and for a thousand names.
  public static let longest = 8 * 1024 * 1024
  static let mostNames = 100
  static let nameLength = 1000
  public static let mostFiles = 1000
  static let fileNameLength = 1024

  case done
  case written(Int)
  case front(app: String?, isSecret: Bool?)
  case left(isSecret: Bool?, hasOwnerApps: Bool?)
  case apps(before: [String], after: [String])
  case files([InsideFile])
  case piece(Data, isLast: Bool)
  case refused(DeskFault)
  case sight(InsideSight)
  case aimed(InsideAim)
  case checked(InsideSight, InsideAim)
  case programs([InsideProgram])
  case work(WorkSays)

  /// Whether this answers that, and holds the measures of the contract.
  public func isAnswer(to ask: InsideAsk) -> Bool {
    switch (ask, self) {
    case (_, .refused): true
    case (.front, .front(let app, _)): app.map(Self.isName) ?? true
    case (.left, .left): true
    case (.note, .apps(let before, let after)):
      [before, after].allSatisfy { $0.count <= Self.mostNames && $0.allSatisfy(Self.isName) }
    case (.files, .files(let all)), (.work(.files), .files(let all)):
      all.count <= Self.mostFiles
        && all.allSatisfy {
          $0.name.utf16.count <= Self.fileNameLength && (0...(1 << 50)).contains($0.bytes)
        }
    case (.next, .piece(let data, let isLast)):
      // One without an end or without a byte would never be over.
      data.count <= Self.largestPiece && (isLast || !data.isEmpty)
    case (.closeOwnerItems, .done), (.type, .done), (.open, .done), (.lay, .done), (.piece, .done),
      (.taken, .done), (.launch, .done):
      true
    case (.write(let text, _, _), .written(let count)): (0...text.count).contains(count)
    case (.sight, .sight(let sight)), (.confirm, .sight(let sight)): Self.isMeasured(sight)
    // A missing named element is a stale target. GuestDesk rejects the step as a conflict.
    case (.check, .checked(let form, let aim)):
      Self.isMeasured(form) && (aim.element.map(Self.isMeasured) ?? true)
    case (.focus, .aimed(let aim)), (.aim, .aimed(let aim)), (.under, .aimed(let aim)):
      aim.element.map(Self.isMeasured) ?? true
    case (.programs, .programs(let all)):
      all.count <= InsideSight.mostPrograms
        && all.allSatisfy { Self.isName($0.id) && Self.isName($0.name) }
    case (.work(let asked), .work(let says)): says.isAnswer(to: asked)
    case (.work(.start), .done), (.work(.say), .done), (.work(.end), .done),
      (.work(.freeze), .done), (.work(.open), .done), (.work(.lay), .done):
      true
    default: false
    }
  }

  private static func isMeasured(_ one: InsideElement) -> Bool {
    one.hasPlace && isName(one.role) && one.label.utf16.count <= InsideSight.longestLabel
      && (one.value?.utf16.count ?? 0) <= InsideSight.longestValue
      && !(one.states.contains(.secret) && one.value != nil)
  }
  private static func isMeasured(_ sight: InsideSight) -> Bool {
    sight.elements.count <= InsideSight.mostElements && sight.elements.allSatisfy(isMeasured)
      && isName(sight.window) && (sight.app.map { isName($0.id) && isName($0.name) } ?? true)
  }
  private static func isName(_ text: String) -> Bool { text.utf16.count <= nameLength }
}
