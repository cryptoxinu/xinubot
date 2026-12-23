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
  public let group: UInt32
  /// An access-control list lets somebody in. One that only forbids does not count.
  public let hasExtraAccess: Bool
  public init(mode: UInt16, owner: UInt32, group: UInt32 = 0, hasExtraAccess: Bool = false) {
    self.mode = mode
    self.owner = owner
    self.group = group
    self.hasExtraAccess = hasExtraAccess
  }
}

/// Reads the protections with status calls only (rule 23). What it may not read is `unknown`, never `ok`.
public struct Posture: Sendable {
  public static let network = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"

  let commands: any CommandRunner
  let files: @Sendable (String) -> FileFacts?
  let home: String
  /// Private folders: the data folder and those that hold a socket.
  let privateFolders: [String]
  /// Our programs and the folders above them.
  let programs: [String]
  /// Where Chrome may be. The first one that is there counts.
  let browsers: [String]
  let user: UInt32
  let userName: String
  /// The administrators the owner has confirmed. Nil before that.
  let confirmed: @Sendable () -> Set<String>?

  public init(
    commands: any CommandRunner, files: @escaping @Sendable (String) -> FileFacts? = fileFacts,
    home: String, privateFolders: [String], programs: [String], browsers: [String],
    user: UInt32 = getuid(), userName: String = NSUserName(),
    administrators: @escaping @Sendable () -> Set<String>?
  ) {
    self.commands = commands
    self.files = files
    self.home = home
    self.privateFolders = privateFolders
    self.programs = programs
    self.browsers = browsers
    self.user = user
    self.userName = userName
    confirmed = administrators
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
    async let account = says(
      "own_account", "/usr/bin/dsmemberutil", ["checkmembership", "-U", userName, "-G", "admin"],
      good: "is not a member", bad: "is a member",
      "This account is an administrator. Xinu Bot needs a standard account with nothing else in it. "
        + "Add one in System Settings, Users & Groups, and open Xinu Host there.")
    async let login = autoLogin()
    async let remote = remoteLogin()
    async let admins = administrators()
    async let route = publicRoute()
    async let restarts = automaticRestarts()
    return await [vault, integrity, firewall, lock, account, login, remote, admins, route]
      + [groupWrite(), browser(), dataFolder(), homeFolder(), restarts]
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

  /// Off is fine. On, it must be open to this account and the administrators only; whether it takes keys only cannot be read from here.
  private func remoteLogin() async -> PostureFinding {
    let job = await commands.run("/bin/launchctl", ["print", "system/com.openssh.sshd"])
    guard let job else { return unknown("remote_login") }
    if job.status == 113 { return ok("remote_login") }
    guard job.status == 0 else { return unknown("remote_login") }
    let group = await commands.run(
      "/usr/bin/dscl", [".", "-read", "/Groups/com.apple.access_ssh", "GroupMembership"])
    guard let group else { return unknown("remote_login") }
    var known = confirmed()
    if known == nil { known = await administratorNames() }
    let others = members(group.output).subtracting(known ?? []).subtracting([userName])
    if group.status != 0 || !others.isEmpty {
      return fault(
        "remote_login", "Remote Login is open to more than this account and the administrators.")
    }
    return unknown(
      "remote_login",
      "Remote Login is on. Check that it takes keys only, and only over the private network.")
  }

  /// Without the accounts of macOS itself, whose names begin with `_`.
  private func members(_ output: String) -> Set<String> {
    guard
      let line = output.split(separator: "\n").first(where: { $0.hasPrefix("GroupMembership:") })
    else { return [] }
    return Set(
      line.split(separator: " ").dropFirst().filter { $0 != "root" && !$0.hasPrefix("_") }
        .map(String.init))
  }

  /// Who may administer this Mac, or nil when it cannot be read.
  public func administratorNames() async -> Set<String>? {
    let group = await commands.run(
      "/usr/bin/dscl", [".", "-read", "/Groups/admin", "GroupMembership"])
    guard let group, group.status == 0 else { return nil }
    return members(group.output)
  }

  /// The owner confirms the list once. From then on only a new name is a fault.
  private func administrators() async -> PostureFinding {
    guard let names = await administratorNames() else { return unknown("admins") }
    guard let confirmed = confirmed() else {
      return unknown(
        "admins", "\(listed(names)) may administer this Mac. Confirm in Setup that this is right.")
    }
    let new = names.subtracting(confirmed)
    return new.isEmpty
      ? ok("admins")
      : fault(
        "admins",
        "New with administrator rights on this Mac: \(listed(new)). Take them away, or confirm the "
          + "list in Setup.")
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
        return fault(
          "group_write",
          "Another account can change Xinu Host. Let an administrator install it again.")
      }
    }
    return missing ? unknown("group_write") : ok("group_write")
  }

  /// The administrators may write to it as well, as they may to the Applications folder itself.
  private func browser() -> PostureFinding {
    guard let facts = browsers.lazy.compactMap({ files($0) }).first else {
      return unknown(
        "browser", "Google Chrome is not installed. Xinu Bot needs it for websites.",
        critical: false)
    }
    let openToGroup = facts.mode & 0o020 != 0 && facts.group != Self.adminGroup
    if facts.mode & 0o002 != 0 || openToGroup || ![0, user].contains(facts.owner) {
      return fault(
        "browser",
        "Google Chrome belongs to another account, which can change it. Put a copy of your own into "
          + "a folder named Applications in the home folder of this account.")
    }
    return ok("browser")
  }
  private static let adminGroup: UInt32 = 80

  private func homeFolder() -> PostureFinding {
    guard let facts = files(home) else { return unknown("home_folder") }
    if isPrivate(facts) { return ok("home_folder") }
    let command = facts.hasExtraAccess ? "chmod -N ~ && chmod 700 ~" : "chmod 700 ~"
    return fault(
      "home_folder",
      "Other accounts can look into the home folder of this account. Run this in Terminal here: "
        + command)
  }

  private func isPrivate(_ facts: FileFacts) -> Bool {
    facts.mode & 0o777 == 0o700 && facts.owner == user && !facts.hasExtraAccess
  }

  private func dataFolder() -> PostureFinding {
    var missing = false
    for path in privateFolders {
      guard let facts = files(path) else {
        missing = true
        continue
      }
      if !isPrivate(facts) {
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
    "own_account": "Whether this account is a standard one",
    "admins": "Who may administer this Mac",
    "public_route": "Whether this Mac is open to the internet",
    "group_write": "The access to the programs of Xinu Bot",
    "home_folder": "The access to the home folder of this account",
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

/// "one, two and three"
public func listed(_ names: Set<String>) -> String {
  names.isEmpty
    ? "Nobody"
    : names.sorted().map(shownName).formatted(.list(type: .and).locale(.init(identifier: "en_GB")))
}

/// Mode, owner, group and access-control list. Nil when it is not there; a link is not followed.
@Sendable public func fileFacts(_ path: String) -> FileFacts? {
  var info = stat()
  guard lstat(path, &info) == 0 else { return nil }
  return FileFacts(
    mode: info.st_mode & 0o7777, owner: info.st_uid, group: info.st_gid,
    hasExtraAccess: letsSomebodyIn(path))
}

private func letsSomebodyIn(_ path: String) -> Bool {
  guard let list = acl_get_link_np(path, ACL_TYPE_EXTENDED) else { return false }
  defer { acl_free(UnsafeMutableRawPointer(list)) }
  var entry: acl_entry_t?
  var next = ACL_FIRST_ENTRY.rawValue
  while acl_get_entry(list, next, &entry) == 0, let one = entry {
    var tag = ACL_UNDEFINED_TAG
    // One that cannot be read counts as one that opens.
    if acl_get_tag_type(one, &tag) != 0 || tag != ACL_EXTENDED_DENY { return true }
    next = ACL_NEXT_ENTRY.rawValue
  }
  return false
}
