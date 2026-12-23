import Foundation
import XinuProtocol

/// One protection of the Mac and what the owner reads about it.
public struct PostureFinding: Sendable, Equatable {
  public enum State: String, Sendable { case ok, fault, unknown }
  public let check: String
  public let state: State
  public let critical: Bool
  /// What is wrong, or what could not be read. Empty when all is well.
  public let sentence: String

  var row: PostureCheck {
    PostureCheck(check: check, state: .init(rawValue: state.rawValue), critical: critical)
  }
}

public struct FileFacts: Sendable, Equatable {
  public let mode: UInt16
  public let owner: UInt32
  public let hasExtraAccess: Bool
  public init(mode: UInt16, owner: UInt32, hasExtraAccess: Bool = false) {
    self.mode = mode
    self.owner = owner
    self.hasExtraAccess = hasExtraAccess
  }
}

/// Reads the protections with status calls only (rule 23). What it may not read is `unknown`, never `ok`.
public struct Posture: Sendable {
  public static let network = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"

  let commands: any CommandRunner
  let files: @Sendable (String) -> FileFacts?
  /// Private folders: the data folder and those that hold a socket.
  let privateFolders: [String]
  /// Our programs and the folders above them.
  let programs: [String]
  let user: UInt32

  public init(
    commands: any CommandRunner, files: @escaping @Sendable (String) -> FileFacts? = fileFacts,
    privateFolders: [String], programs: [String], user: UInt32 = getuid()
  ) {
    self.commands = commands
    self.files = files
    self.privateFolders = privateFolders
    self.programs = programs
    self.user = user
  }

  public func read() async -> [PostureFinding] {
    async let vault = says(
      "filevault", "/usr/bin/fdesetup", ["status"], good: "FileVault is On",
      bad: "FileVault is Off",
      "FileVault is off. Turn it on in System Settings, Privacy & Security.")
    async let integrity = says(
      "sip", "/usr/bin/csrutil", ["status"], good: "status: enabled", bad: "status: disabled",
      "System Integrity Protection is off.")
    async let firewall = says(
      "firewall", "/usr/libexec/ApplicationFirewall/socketfilterfw", ["--getglobalstate"],
      good: "Firewall is enabled", bad: "Firewall is disabled",
      "The firewall is off. Turn it on in System Settings, Network.")
    async let lock = says(
      "screen_lock", "/usr/sbin/sysadminctl", ["-screenLock", "status"], good: "delay is",
      bad: "is off", "The screen does not lock. Ask for the password after the screen turns off.")
    async let login = autoLogin()
    async let remote = remoteLogin()
    async let admins = administrators()
    async let route = publicRoute()
    async let restarts = automaticRestarts()
    return await [vault, integrity, firewall, lock, login, remote, admins, route]
      + [groupWrite(), dataFolder(), restarts]
  }

  private func says(
    _ check: String, _ path: String, _ arguments: [String], good: String, bad: String,
    _ sentence: String
  ) async -> PostureFinding {
    let text = await commands.run(path, arguments)?.output ?? ""
    if text.contains(bad) { return fault(check, sentence) }
    return text.contains(good) ? ok(check) : unknown(check)
  }

  private func autoLogin() async -> PostureFinding {
    let answer = await commands.run(
      "/usr/bin/defaults", ["read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"])
    guard let answer else { return unknown("auto_login") }
    if answer.status == 0 {
      return fault("auto_login", "This Mac logs in by itself after a start. Turn that off.")
    }
    return isAbsent(answer) ? ok("auto_login") : unknown("auto_login")
  }

  private func isAbsent(_ answer: CommandResult) -> Bool {
    answer.output.contains("does not exist") || answer.output.contains("Could not find key")
  }

  /// Off is fine. On, it must be open to named accounts only; whether it takes keys only cannot be read from here.
  private func remoteLogin() async -> PostureFinding {
    let job = await commands.run("/bin/launchctl", ["print", "system/com.openssh.sshd"])
    guard let job else { return unknown("remote_login") }
    if job.status == 113 { return ok("remote_login") }
    guard job.status == 0 else { return unknown("remote_login") }
    let group = await commands.run(
      "/usr/bin/dscl", [".", "-read", "/Groups/com.apple.access_ssh", "GroupMembership"])
    guard let group else { return unknown("remote_login") }
    let names = members(group.output)
    if group.status != 0 || names.count > 1 {
      return fault("remote_login", "Remote Login is open to more than your own account.")
    }
    return unknown(
      "remote_login",
      "Remote Login is on. Check that it takes keys only, and only over the private network.")
  }

  private func members(_ output: String) -> [Substring] {
    guard
      let line = output.split(separator: "\n").first(where: { $0.hasPrefix("GroupMembership:") })
    else { return [] }
    return line.split(separator: " ").dropFirst().filter { $0 != "root" }
  }

  private func administrators() async -> PostureFinding {
    let group = await commands.run(
      "/usr/bin/dscl", [".", "-read", "/Groups/admin", "GroupMembership"])
    guard let group, group.status == 0 else { return unknown("admins") }
    let count = members(group.output).count
    return count <= 1
      ? ok("admins")
      : fault("admins", "Another account has administrator rights on this Mac.")
  }

  private func publicRoute() async -> PostureFinding {
    let answer = await commands.run(Self.network, ["funnel", "status", "--json"])
    guard let answer, answer.status == 0,
      let value = try? JSONDecoder().decode(JSONValue.self, from: Data(answer.output.utf8)),
      case .object(let fields) = value
    else { return unknown("public_route") }
    let isOpen = Self.hasOpenRoute(.object(fields))
    return isOpen
      ? fault("public_route", "The private network publishes a port of this Mac to the internet.")
      : ok("public_route")
  }

  /// `AllowFunnel` may also stand inside a service or a foreground session.
  private static func hasOpenRoute(_ value: JSONValue) -> Bool {
    switch value {
    case .object(let fields):
      fields.contains { name, inner in
        name == "AllowFunnel" ? inner.fields.values.contains(.bool(true)) : hasOpenRoute(inner)
      }
    case .array(let items): items.contains(where: hasOpenRoute)
    default: false
    }
  }

  private func automaticRestarts() async -> PostureFinding {
    let answer = await commands.run(
      "/usr/bin/defaults",
      ["read", "/Library/Preferences/com.apple.SoftwareUpdate", "AutomaticallyInstallMacOSUpdates"])
    let on = answer?.output.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let answer, on == "1" || on == "0" || isAbsent(answer) else {
      return unknown("automatic_restarts", critical: false)
    }
    return on == "1"
      ? PostureFinding(
        check: "automatic_restarts", state: .fault, critical: false,
        sentence:
          "macOS may restart this Mac for an update. Xinu Bot then waits for your login.")
      : ok("automatic_restarts", critical: false)
  }

  private func groupWrite() -> PostureFinding {
    var missing = false
    for path in programs {
      // The administrators may write to this one, as macOS sets it up.
      if path == "/Applications" { continue }
      guard let facts = files(path) else {
        missing = true
        continue
      }
      if facts.mode & 0o022 != 0 || ![0, user].contains(facts.owner) {
        return fault("group_write", "Another account can change a program that Xinu Bot runs.")
      }
    }
    return missing ? unknown("group_write") : ok("group_write")
  }

  private func dataFolder() -> PostureFinding {
    var missing = false
    for path in privateFolders {
      guard let facts = files(path) else {
        missing = true
        continue
      }
      if facts.mode & 0o777 != 0o700 || facts.owner != user || facts.hasExtraAccess {
        return fault("data_folder", "Another account may read the data of Xinu Bot.")
      }
    }
    return missing ? unknown("data_folder") : ok("data_folder")
  }

  private static let titles = [
    "filevault": "FileVault",
    "sip": "System Integrity Protection",
    "firewall": "The firewall",
    "screen_lock": "The screen lock",
    "auto_login": "Whether this Mac logs in by itself",
    "remote_login": "Remote Login",
    "admins": "Who may administer this Mac",
    "public_route": "Whether this Mac is open to the internet",
    "group_write": "The access to the programs of Xinu Bot",
    "data_folder": "The access to the data of Xinu Bot",
    "automatic_restarts": "Whether updates restart this Mac by themselves",
  ]

  private func ok(_ check: String, critical: Bool = true) -> PostureFinding {
    PostureFinding(check: check, state: .ok, critical: critical, sentence: "")
  }
  private func fault(_ check: String, _ sentence: String) -> PostureFinding {
    PostureFinding(check: check, state: .fault, critical: true, sentence: sentence)
  }
  private func unknown(
    _ check: String, _ sentence: String? = nil, critical: Bool = true
  ) -> PostureFinding {
    PostureFinding(
      check: check, state: .unknown, critical: critical,
      sentence: sentence ?? "\(Self.titles[check] ?? check) could not be checked.")
  }
}

/// Mode, owner and whether there is an access-control list. Nil when it is not there; a link is not followed.
@Sendable public func fileFacts(_ path: String) -> FileFacts? {
  var info = stat()
  guard lstat(path, &info) == 0 else { return nil }
  let list = acl_get_link_np(path, ACL_TYPE_EXTENDED)
  if let list { acl_free(UnsafeMutableRawPointer(list)) }
  return FileFacts(mode: info.st_mode & 0o7777, owner: info.st_uid, hasExtraAccess: list != nil)
}
