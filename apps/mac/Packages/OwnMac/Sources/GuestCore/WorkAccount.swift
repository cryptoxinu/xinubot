import Darwin
import Foundation

/// The guest's second account, for the programs of bots (L60, rule 35). It is hidden, nobody can sign in to it, it is no
/// administrator, and its home is closed to all others, as the home of the desktop is to it.
public struct WorkAccount: Equatable, Sendable {
  public static let name = "xinuwork"
  /// Below 500, where macOS keeps what is no person.
  static let number: uid_t = 487
  public static let home = "/private/var/xinu-work"

  public let uid: uid_t
  public let gid: gid_t

  /// As root. Nil when macOS does not make it, and then nothing is ever started there.
  public static func made() -> WorkAccount? {
    if let there = found() { return there.hasHome() ? there : nil }
    let (user, group) = ("/Users/\(name)", "/Groups/\(name)")
    let steps = [
      [group], [group, "PrimaryGroupID", "\(number)"],
      [user], [user, "UniqueID", "\(number)"], [user, "PrimaryGroupID", "\(number)"],
      [user, "NFSHomeDirectory", home], [user, "UserShell", "/usr/bin/false"],
      [user, "RealName", "Xinu Bot"], [user, "IsHidden", "1"],
      // No password is this one.
      [user, "Password", "*"],
    ]
    for step in steps where !run("/usr/bin/dscl", [".", "-create"] + step) { return nil }
    guard let there = found(), there.hasHome() else { return nil }
    return there
  }

  static func found() -> WorkAccount? {
    guard let about = getpwnam(name)?.pointee, about.pw_uid == number, about.pw_gid == number,
      String(cString: about.pw_dir) == home
    else { return nil }
    return WorkAccount(uid: about.pw_uid, gid: about.pw_gid)
  }

  private func hasHome() -> Bool {
    if mkdir(Self.home, 0o700) != 0 && errno != EEXIST { return false }
    var about = stat()
    guard lstat(Self.home, &about) == 0, about.st_mode & S_IFMT == S_IFDIR else { return false }
    return lchown(Self.home, uid, gid) == 0 && chmod(Self.home, 0o700) == 0
  }

  /// This process is that account from here on, and cannot go back. The list of groups is empty but for its own, so what
  /// is open to every person of this Mac's group is not open to it.
  public func enter() -> Bool {
    var only = gid
    guard setgroups(1, &only) == 0, setgid(gid) == 0, setuid(uid) == 0 else { return false }
    umask(0o077)
    return getuid() == uid && geteuid() == uid && getgid() == gid && getegid() == gid
      && setuid(0) != 0 && chdir(Self.home) == 0
  }

  static func run(_ program: String, _ arguments: [String]) -> Bool {
    let order = Process()
    order.executableURL = URL(filePath: program)
    order.arguments = arguments
    order.standardInput = FileHandle.nullDevice
    order.standardOutput = FileHandle.nullDevice
    order.standardError = FileHandle.nullDevice
    guard (try? order.run()) != nil else { return false }
    order.waitUntilExit()
    return order.terminationStatus == 0
  }
}
