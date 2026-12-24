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
  /// These are the facts of a link, and not of what it names.
  public let isLink: Bool
  public init(
    mode: UInt16, owner: UInt32, group: UInt32 = 0, hasExtraAccess: Bool = false,
    isLink: Bool = false
  ) {
    self.mode = mode
    self.owner = owner
    self.group = group
    self.hasExtraAccess = hasExtraAccess
    self.isLink = isLink
  }
}

/// One look at the Mac. The lists are read once, so that Setup and Health speak of the same one.
public struct PostureReading: Sendable, Equatable {
  public var findings: [PostureFinding]
  /// Who may administer this Mac, beside the account of Xinu Bot itself. Nil when it could not be read in full.
  public var administrators: Set<String>?
}

/// Reads the protections with status calls only (rule 23). What it may not read is `unknown`, never `ok`.
public struct Posture: Sendable {
  public static let network = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"

  let commands: any CommandRunner
  let files: @Sendable (String) -> FileFacts?
  /// Certainly not there, which is more than that it could not be read.
  let isAbsent: @Sendable (String) -> Bool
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
    isAbsent: @escaping @Sendable (String) -> Bool = fileIsAbsent, home: String,
    privateFolders: [String], programs: [String], browsers: [String],
    user: UInt32 = getuid(), userName: String = NSUserName(),
    administrators: @escaping @Sendable () -> Set<String>?
  ) {
    self.commands = commands
    self.files = files
    self.isAbsent = isAbsent
    self.home = home
    self.privateFolders = privateFolders
    self.programs = programs
    self.browsers = browsers
    self.user = user
    self.userName = userName
    confirmed = administrators
  }

  public func read() async -> PostureReading {
    let groups = Membership(commands: commands)
    async let listed = groups.members(of: "admin")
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
    async let ownMembership = groups.isMember(userName, "admin")
    async let login = autoLogin()
    async let route = publicRoute()
    async let restarts = automaticRestarts()
    var names: Set<String>?
    // An empty list is no list: a Mac has an administrator.
    if case .names(let all) = await listed, !all.isEmpty { names = all.subtracting([userName]) }
    let account = ownAccount(await ownMembership)
    let remote = await remoteLogin(names, groups)
    let findings =
      await [
        vault, integrity, firewall, lock, account, login, remote, administrators(names), route,
      ]
      + [groupWrite(), browser(), dataFolder(), homeFolder(), restarts]
    return PostureReading(findings: findings, administrators: names)
  }

  private func ownAccount(_ isAdministrator: Bool?) -> PostureFinding {
    guard let isAdministrator else { return unknown("own_account") }
    guard isAdministrator else { return ok("own_account") }
    return fault(
      "own_account",
      "This account is an administrator. Xinu Bot needs a standard account with nothing else in it. "
        + "Add one in System Settings, Users & Groups, and open Xinu Host there.")
  }

  private func says(
    _ check: String, _ path: String, _ arguments: [String], good: String, bad: String,
    _ sentence: String
  ) async -> PostureFinding {
    // Each of these tools ends with 0 when it knows the answer.
    guard let answer = await commands.run(path, arguments), answer.status == 0 else {
      return unknown(check)
    }
    let text = answer.output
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
    return hasNoKey(answer) ? ok("auto_login") : unknown("auto_login")
  }

  private func hasNoKey(_ answer: CommandResult) -> Bool {
    answer.status == 1 && answer.output.contains(/does not exist|Could not find key/)
  }

  /// Off is fine. On, it must be open to this account and the administrators only; whether it takes keys only cannot be read from here.
  private func remoteLogin(_ administrators: Set<String>?, _ groups: Membership) async
    -> PostureFinding
  {
    let job = await commands.run("/bin/launchctl", ["print", "system/com.openssh.sshd"])
    guard let job else { return unknown("remote_login") }
    if job.status == 113 { return ok("remote_login") }
    guard job.status == 0 else { return unknown("remote_login") }
    let open = fault(
      "remote_login", "Remote Login is open to more than this account and the administrators.")
    switch await groups.members(of: "com.apple.access_ssh") {
    // Without the group it is open to everybody.
    case .noGroup: return open
    case .unknown: return unknown("remote_login")
    case .names(let names):
      guard let known = confirmed() ?? administrators else { return unknown("remote_login") }
      if !names.subtracting(known).subtracting([userName]).isEmpty { return open }
    }
    return unknown(
      "remote_login",
      "Remote Login is on. Check that it takes keys only, and only over the private network.")
  }

  /// The owner confirms the list once. From then on only a new name is a fault.
  private func administrators(_ names: Set<String>?) -> PostureFinding {
    guard let names else {
      return unknown(
        "admins",
        "Who may administer this Mac could not be read in full. An administrator can look in System "
          + "Settings, Users & Groups.")
    }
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
    guard let answer else { return unknown("automatic_restarts", critical: false) }
    // Only an answer that came with success is one.
    let on =
      answer.status == 0 ? answer.output.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    guard on == "1" || on == "0" || hasNoKey(answer) else {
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
      if facts.mode & 0o022 != 0 || ![0, user].contains(facts.owner) || facts.hasExtraAccess {
        return fault(
          "group_write",
          "Another account can change Xinu Host. Let an administrator install it again.")
      }
    }
    return missing ? unknown("group_write") : ok("group_write")
  }

  /// The administrators may write to it as well, as they may to the Applications folder itself.
  private func browser() -> PostureFinding {
    // The first one that is there is the one that is started, so one that cannot be read is not passed over.
    guard let path = browsers.first(where: { !isAbsent($0) }) else {
      return unknown(
        "browser", "Google Chrome is not installed. Xinu Bot needs it for websites.",
        critical: false)
    }
    guard let facts = files(path) else { return unknown("browser") }
    let openToGroup = facts.mode & 0o020 != 0 && facts.group != Self.adminGroup
    if facts.mode & 0o002 != 0 || openToGroup || ![0, user].contains(facts.owner)
      || facts.hasExtraAccess
    {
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
    "browser": "Who can change Google Chrome",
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

/// Mode, owner, group and access-control list. Nil when they could not be read; a link is not followed.
@Sendable public func fileFacts(_ path: String) -> FileFacts? {
  var info = stat()
  guard lstat(path, &info) == 0 else { return nil }
  return FileFacts(
    mode: info.st_mode & 0o7777, owner: info.st_uid, group: info.st_gid,
    hasExtraAccess: letsSomebodyIn(path), isLink: info.st_mode & S_IFMT == S_IFLNK)
}

/// True only when macOS says that nothing is there.
@Sendable public func fileIsAbsent(_ path: String) -> Bool {
  var info = stat()
  return lstat(path, &info) != 0 && (errno == ENOENT || errno == ENOTDIR)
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
