import Darwin
import Foundation

/// Where `xinu-vm` runs (CHANGES 1082). It holds the end of a computer in which foreign programs run, so whoever breaks out
/// of that finds this one guest and the proxy's socket, and nothing else of the account: no home folder, no Keychain, no
/// network. The guest's processors run in a process of Apple's, which has a sandbox of its own that is not ours to change.
struct MachineSandbox: Sendable, Equatable {
  enum Work: Sendable, Equatable {
    /// A guest that stands. `way`: the socket of the daemon's proxy.
    case run(way: String)
    /// Apple's image, the installer and the first start in a window, with the owner in front of it. Nothing foreign has
    /// run in this guest yet.
    case make
    /// Asks Apple for the newest image, and touches no guest.
    case look
  }

  let work: Work
  /// The folder of the guest.
  var folder: String?
  /// The disk with its helper.
  var kit: String?

  /// The framework reaches its own process under this name, and nothing else is asked for by a guest that runs.
  private static let framework = "com.apple.Virtualization.VirtualMachine"
  private static let notices = ["com.apple.system.logger", "com.apple.system.notification_center"]
  /// Whoever may ask these gets at the Keychain.
  private static let keychain = [
    "com.apple.SecurityServer", "com.apple.secd", "com.apple.securityd.xpc",
  ]

  func plan(program: String, data: URL) -> LaunchPlan {
    let program = SandboxText.real(program)
    return LaunchPlan(
      program: SandboxText.tool, arguments: ["-p", profile(program: program), program], data: data)
  }

  /// The last rule that fits wins.
  func profile(program: String) -> String {
    let own = (["(version 1)"] + (isRunning ? Self.closed : Self.open)).joined(separator: "\n")
    return ([own] + rules(program: program)).joined(separator: "\n")
  }

  private var isRunning: Bool { if case .run = work { true } else { false } }

  private static let closed = ["(deny default)", "(allow sysctl-read)"]
  /// A window needs a great many services of the system. Here only what must not be reached is named.
  private static let open = [
    "(allow default)",
    "(deny process-exec*)",
    "(deny appleevent-send)",
    "(deny mach-lookup \(SandboxText.each("global-name", keychain)))",
    "(deny file* (subpath \(SandboxText.quoted(home))))",
    // Apple's servers over HTTPS. Which of them is seen to in `Download`.
    "(deny network-outbound (remote ip4 \"*:*\") (remote ip6 \"*:*\"))",
    "(allow network-outbound (remote ip4 \"*:443\") (remote ip6 \"*:443\"))",
    "(deny network-outbound (remote ip4 \"localhost:*\") (remote ip6 \"localhost:*\"))",
    "(deny network-inbound (local ip))",
  ]

  private func rules(program: String) -> [String] {
    let each = SandboxText.each
    let (folders, kits) = (
      folder.map { [SandboxText.real($0)] } ?? [], kit.map { [SandboxText.real($0)] } ?? []
    )
    var rules = [
      "(allow process-exec (literal \(SandboxText.quoted(program))))",
      "(deny sysctl-read (sysctl-name-prefix \"kern.proc\"))",
      "(deny process-info*)",
      "(allow process-info* (target self))",
      "(allow signal (target self))",
      "(allow file-read* \(each("literal", ["/", program])) \(each("subpath", SandboxText.system)))",
      "(allow file-read* file-write-data \(each("literal", SandboxText.devices)))",
      "(allow file-read-metadata \(each("path-ancestors", [program] + folders + kits)))",
    ]
    // With everything that a sandbox knows of a file: the framework hands the disk on to its own process.
    if !folders.isEmpty { rules.append("(allow file* \(each("subpath", folders)))") }
    if !kits.isEmpty {
      rules.append("(allow file-read* file-issue-extension \(each("literal", kits)))")
    }
    if case .run(let way) = work {
      let way = SandboxText.real(way)
      rules += [
        "(allow mach-lookup (xpc-service-name \(SandboxText.quoted(Self.framework)))"
          + " \(each("global-name", Self.notices)))",
        "(allow file-read-metadata \(each("path-ancestors", [way])) (literal \"/var\"))",
        "(allow network-outbound (literal \(SandboxText.quoted(way))))",
      ]
    }
    return rules
  }

  /// Of the account, as the system knows it: a variable of the environment could name another one.
  private static let home: String = {
    let known = getpwuid(getuid()).flatMap { $0.pointee.pw_dir }.map { String(cString: $0) }
    return SandboxText.real(known ?? NSHomeDirectory())
  }()
}
