import Foundation

/// The read-only disk from which our program gets into the guest (L60, rules 6 and 23). It is attached at each start.
public enum HelperKit {
  /// Of the guest's helper. Raised with every change of what runs in the guest.
  public static let version = "3"
  public static let volume = "Xinu Bot"
  /// What the owner opens, once.
  public static let installer = "Install.command"
  /// Everything else lies in here.
  public static let folder = "xinu"
  public static let program = "xinu-guest"
  /// Where the two processes of the helper meet, in a folder that is root's alone.
  public static let meeting = "/var/run/xinu-desk.sock"
  /// The program, as the guest sees it.
  public static let inGuest = "/Volumes/\(volume)/\(folder)/\(program)"
}

/// The one account of the guest. The framework makes it at the first start, and Xinu Host keeps the password as a secret.
public struct GuestLogin: Codable, Equatable, Sendable, CustomStringConvertible {
  public static let name = "xinu"
  /// These lie on the same keys of an American, a German and a French keyboard, so typing them needs no knowledge of the
  /// guest's layout.
  static let letters = Array("bcdefghijklnoprstuvx")
  /// 20 letters, so more than 100 bits.
  static let length = 24

  public var username: String
  public var password: String

  public init(username: String, password: String) {
    self.username = username
    self.password = password
  }

  public static func new() -> GuestLogin {
    var random = SystemRandomNumberGenerator()
    let password = (0..<length).map { _ in letters.randomElement(using: &random)! }
    return GuestLogin(username: name, password: String(password))
  }

  public var description: String { "the login of the guest" }
}

/// How far the making of a guest is (L60, rules 4 and 6).
public enum MakingStep: String, CaseIterable, Codable, Sendable {
  /// Apple is asked which macOS there is.
  case image
  case download
  case install
  /// It stands in a window, and the owner installs the helper.
  case setUp = "set_up"
  case shutDown = "shut_down"
}

/// Why no guest came of it. Whatever was made so far is gone then.
public enum MakingFault: String, Error, CaseIterable, Codable, Sendable {
  /// Apple named no image, or none that this Mac can run.
  case noImage = "no_image"
  /// Apple's framework does not run it on this Mac.
  case refused
  case download
  case install
  case start
  /// The owner closed the window, or shut the guest down in it.
  case closed
  /// It did not shut down, and a guest that was cut off is nothing to go back to.
  case shutDown = "shut_down"
  /// A file could not be written, or a guest is there already.
  case files
  /// Nothing is free any more where it lies.
  case full
  /// It needs more memory, cores or room than was kept free for it.
  case larger
  /// A step took longer than it ever should.
  case late
}
