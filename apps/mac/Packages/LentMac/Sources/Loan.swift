import CoreGraphics
import MacCore

/// One piece of work for which this Mac is lent (R-730).
public struct Loan: Equatable, Sendable {
  public enum Sees: Equatable, Sendable {
    /// One program, and nothing of any other one.
    case program(InsideProgram)
    case screen
  }

  /// Another one for each.
  public let number: Int
  /// Nil: only a folder is lent.
  public let sees: Sees?
  public let folder: String?
  /// What this Mac shows its owner all the time.
  public let bot: String
  public let work: String

  public init(number: Int, sees: Sees?, folder: String?, bot: String, work: String) {
    self.number = number
    self.sees = sees
    self.folder = folder
    self.bot = bot
    self.work = work
  }
}

/// Why it ended at this Mac.
public enum LoanEnd: String, Sendable { case owner, locked, failed }

/// Why something was not done.
public enum LentFault: Error, Equatable, Sendable {
  case desk(DeskFault)
  /// Somebody is at this Mac.
  case held
  /// Another program than the lent one, or one that is never lent.
  case never
  case locked
}

/// What this Mac says by itself of what is lent.
public enum LentWord: Equatable, Sendable {
  case held(Int, Bool)
  case over(Int, LoanEnd)
}

/// The programs that a bot never sees and never touches here, also where the whole screen is lent.
public struct NeverLent: Sendable {
  /// They hold passwords, or ask the owner for one or for a permission of macOS.
  static let always = [
    "com.apple.Passwords", "com.apple.keychainaccess", "com.apple.SecurityAgent",
    "com.apple.loginwindow", "com.apple.coreautha", "com.apple.LocalAuthentication.UIAgent",
    "com.apple.UserNotificationCenter", "com.1password.1password", "com.bitwarden.desktop",
  ]
  /// macOS shows the panels for opening and saving in a program of its own, over the one that asked for it.
  static let panels = "com.apple.appkit.xpc.openandsavepanelservice"

  private let ids: Set<String>
  /// `ours`: this app and the one in which the owner talks to their bots.
  public init(ours: [String]) { ids = Set((Self.always + ours).map { $0.lowercased() }) }

  public func contains(_ id: String) -> Bool { ids.contains(id.lowercased()) }

  /// Whether the bot may touch or see this program now. Nil: nobody can say which one it is.
  func allows(_ id: String?, in sees: Loan.Sees) -> Bool {
    switch sees {
    case .screen: return id.map { !contains($0) } ?? true
    case .program(let lent):
      guard let id = id?.lowercased() else { return false }
      return id == lent.id.lowercased() || id == Self.panels
    }
  }
}

// MARK: What macOS does

/// The screen of this Mac, or one that a test plays. Only the main one is ever lent.
@MainActor public protocol LentScreen: AnyObject {
  /// In points.
  var size: ScreenSize { get }
  var isLocked: Bool { get }
  /// Whether macOS lets this app see it.
  var maySee: Bool { get }
  /// Only what is lent, and nothing of what never is. Nil: there is no picture now.
  func draw(_ sees: Loan.Sees, never: NeverLent, longest: Int) async -> CGImage?
  /// The screen does not go dark for want of a hand while something is lent. `locked`: called when it is locked.
  func begin(locked: @escaping @MainActor () -> Void)
  func end()
}

/// Whose each thing is. The calls go to other programs and may take a second.
public protocol LentPlaces: Sendable {
  /// The bundle id of the program that would get a press here.
  func owner(x: Double, y: Double) -> String?
  /// The one that would get a key.
  func focus() -> String?
  func front() -> String?
}

/// The mouse and the keyboard of this Mac.
@MainActor public protocol LentInput: AnyObject {
  /// Begins to watch whether somebody is at this Mac. False: macOS does not allow it, and then nothing is lent.
  func begin(touched: @escaping @MainActor () -> Void) -> Bool
  /// It is true before `touched` is called, so it is asked before each step.
  var isTouched: Bool { get }
  func letGoOn()
  func take(_ step: ScreenStep)
  /// By the letter itself, whichever keyboard this Mac has.
  func type(_ letter: Character)
  func end()
}
