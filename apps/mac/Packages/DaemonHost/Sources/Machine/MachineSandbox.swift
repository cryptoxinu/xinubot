import Darwin
import Foundation
import HelperCore

/// Where `xinu-vm` runs (CHANGES 1082 and 1218). It holds the end of a computer in which foreign programs run, so whoever
/// breaks out of that finds this one guest and the proxy's socket, and nothing else of the account: no home folder, no
/// Keychain, no network. It draws one window that nobody sees. The guest's processors run in a process of Apple's, which has a
/// sandbox of its own that is not ours to change.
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
  /// The folder in which it works. Of one that runs a guest that is the live set alone, without the copies.
  var folder: String?
  /// The disk with its helper.
  var kit: String?

  /// The framework reaches its own process under this name, and nothing else is asked for by a guest that runs.
  private static let framework = "com.apple.Virtualization.VirtualMachine"
  private static let notices = ["com.apple.system.logger", "com.apple.system.notification_center"]
  /// For the one window that nobody sees (L60, rule 26), and open for as long as a guest runs: a sandbox is set when the
  /// program starts, and nothing that is ours can open more of it later, when somebody looks, or close it again. This is no
  /// small thing. Whoever breaks out of the guest can ask the window server which windows there are, and draw some of their
  /// own. That it gives them no picture of another program, no key that is pressed and no way to press one is up to the
  /// permissions of macOS, which `xinu-vm` never has, and not to this list. The clipboard is not open, and neither is whoever
  /// gives those permissions. Guests have started with it on a host (CHANGES 1821), and nobody has looked at their picture yet:
  /// what `view_in_sandbox` shows to be missing is added then.
  static let window = [
    "com.apple.windowserver.active", "com.apple.CARenderServer", "com.apple.window_proxies",
    "com.apple.coreservices.launchservicesd", "com.apple.lsd.mapdb", "com.apple.fonts",
    "com.apple.FontObjectsServer",
  ]
  /// Pictures in the memory that the window and the view share, and the graphics of the Mac.
  static let surfaces = ["IOSurfaceRootUserClient", "AGXDeviceUserClient"]
  /// Without these three things Apple's framework starts no guest that has a screen (CHANGES 1821, seen on a host with macOS
  /// 27.0). It makes folders for the graphics of the guest in the caches of the account, whose place `dirhelper` tells, and
  /// hands them and a few rights to its own process. Without any one of these seven it started nothing. The names for sound,
  /// a device at a USB port, the neural engine, a network and a folder of this Mac are not here.
  static let caches = "com.apple.bsd.dirhelper"
  static let cached = ["com.apple.paravirtualizedgraphics-", "com.apple.metal-"]
  static let handedOn = [
    "paravirtualized-graphics", "io-surface", "videotoolbox", "fp", "avp.rtc", "strong-identity",
    "usb-hci",
  ].map {
    "com.apple.virtualization.extension.\($0)"
  }
  /// Whoever may ask these gets at the Keychain.
  private static let keychain = [
    "com.apple.SecurityServer", "com.apple.secd", "com.apple.securityd.xpc",
  ]

  func plan(program: String, data: URL) -> LaunchPlan {
    let program = SandboxText.real(program)
    let text = profile(program: program, data: Disk.path(data))
    return LaunchPlan(
      program: SandboxText.tool, arguments: ["-p", text, program], data: data)
  }

  /// The last rule that fits wins. `data`: the folder in which everything of the bot lies.
  func profile(program: String, data: String) -> String {
    let own = isRunning ? Self.closed : Self.open + [Self.away(from: data)] + Self.sockets
    return (["(version 1)"] + own + rules(program: program)).joined(separator: "\n")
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
  /// With volumes of its own the data lies outside the home folder (R-561), and other volumes are nobody's business here.
  private static func away(from data: String) -> String {
    let places = [SandboxText.real(data), DataVolume.base, "/Volumes"]
    return "(deny file* \(SandboxText.each("subpath", places)))"
  }
  /// A Unix socket is a way to another program of this account, as that of the daemon is. This one tells the names of sites.
  private static let sockets = [
    "(deny network-outbound (subpath \"/\"))",
    "(allow network-outbound (literal \"/private/var/run/mDNSResponder\"))",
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
          + " \(each("global-name", Self.notices + Self.window + [Self.caches])))",
        "(allow iokit-open \(each("iokit-user-client-class", Self.surfaces)))",
        "(allow file-read-metadata \(each("path-ancestors", [way])) (literal \"/var\"))",
        "(allow network-outbound (literal \(SandboxText.quoted(way))))",
        "(allow generic-issue-extension \(each("extension-class", Self.handedOn)))",
      ]
      if let place = Self.cacheFolder {
        rules.append("(allow file* \(each("prefix", Self.cached.map { "\(place)/\($0)" })))")
      }
    }
    return rules
  }

  /// The folder for caches of this account, as the framework finds it too.
  static let cacheFolder: String? = {
    var room = [CChar](repeating: 0, count: Int(PATH_MAX))
    let length = confstr(_CS_DARWIN_USER_CACHE_DIR, &room, room.count)
    guard length > 1, length <= room.count else { return nil }
    return SandboxText.real(
      String(decoding: room.prefix(length - 1).map { UInt8(bitPattern: $0) }, as: UTF8.self))
  }()

  /// Of the account, as the system knows it: a variable of the environment could name another one.
  private static let home: String = {
    let known = getpwuid(getuid()).flatMap { $0.pointee.pw_dir }.map { String(cString: $0) }
    return SandboxText.real(known ?? NSHomeDirectory())
  }()
}
