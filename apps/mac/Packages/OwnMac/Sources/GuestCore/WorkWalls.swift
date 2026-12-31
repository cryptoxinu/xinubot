import Darwin
import Foundation
import MacCore

/// The second wall around a job (L60, rule 37). The first are the rights of its account. Whoever gets over one still stands
/// before the other. macOS holds each process that a job starts in the same walls, for good.
struct WorkWalls: Sendable {
  let place: WorkPlace
  let project: String
  /// Where its words go. It holds this file open and lies outside of the project.
  let output: String
  /// The port of its way out on the loopback. Nil: it has none.
  var way: UInt16?
  var agent: String?

  /// Where something else than a job listens on this Mac.
  static let closedPorts: [UInt16] = [22, 88, 445, 548, 631, 3128, 3129, 3130, 3283, 5900]
  /// They hand something to a service that would go on outside, or change who somebody is.
  private static let never = [
    "/usr/bin/open", "/usr/bin/osascript", "/usr/bin/security", "/bin/launchctl", "/usr/bin/at",
    "/usr/bin/batch", "/usr/bin/crontab", "/usr/bin/sudo", "/usr/bin/su", "/usr/bin/login",
    "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/sbin/screencapture",
  ]
  /// What compilers, runtimes and fetchers ask: accounts, notices, settings, certificates and what changed in a folder.
  private static let services = [
    "com.apple.system.opendirectoryd.libinfo", "com.apple.system.opendirectoryd.membership",
    "com.apple.system.notification_center", "com.apple.system.logger", "com.apple.logd",
    "com.apple.SystemConfiguration.configd", "com.apple.SystemConfiguration.DNSConfiguration",
    "com.apple.cfprefsd.agent", "com.apple.cfprefsd.daemon", "com.apple.trustd",
    "com.apple.trustd.agent", "com.apple.FSEvents", "com.apple.diagnosticd",
  ]

  var profile: String {
    let own = place.folder(project)
    let ports = Self.closedPorts + (way == nil ? [WorkHelper.proxyPort] : [])
    var rules = [
      "(version 1)",
      "(allow default)",
      // Other people's things, other projects, sign-ins and the disks that are attached.
      "(deny file-read* file-write* file-link \(Self.each("subpath", ["/Users", "/Volumes", "/Network", place.root, "/private/tmp", "/private/var/folders", "/private/var/root"])))",
      // The data volume has a second name in there.
      "(deny file-read* (subpath \"/System/Volumes\"))",
      "(allow file-read* (subpath \"/System/Volumes/Preboot/Cryptexes\"))",
      "(deny file-write*)",
      "(allow file-write-data (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") (literal \"/dev/dtracehelper\") (subpath \"/dev/fd\"))",
      "(allow file-read-metadata \(Self.each("path-ancestors", [own, place.programs])))",
      "(allow file-read* file-write* file-link \(Self.each("subpath", [own])))",
      "(allow file-read* \(Self.each("subpath", [place.programs])))",
      // `cat` and others ask what they write to, and end when they are not told. They still cannot read or open it.
      "(allow file-read-metadata \(Self.each("literal", [output])))",
      "(deny file-write-flags file-write-acl file-write-setugid file-mknod)",
      "(deny process-exec \(Self.each("literal", Self.never)))",
    ]
    if let agent {
      let kept = place.signIn(agent)
      // Its program alone reads its sign-in: no command that it starts for a task does.
      rules += [
        "(allow file-read-metadata \(Self.each("path-ancestors", [kept])))",
        "(with-filter (process-path \(Self.quoted("\(place.programs)/\(agent)"))) (allow file-read* file-write* \(Self.each("subpath", [kept]))))",
      ]
    }
    rules += [
      "(deny signal)",
      "(allow signal (target same-sandbox))",
      // The words and the surroundings of another job hold its credential.
      "(deny sysctl-read (sysctl-name-prefix \"kern.proc\"))",
      "(deny process-info*)",
      "(allow process-info* (target same-sandbox))",
      "(deny mach-lookup)",
      "(allow mach-lookup \(Self.each("global-name", Self.services)))",
      "(deny mach-register job-creation appleevent-send iokit-open)",
      // No socket of the host's link, and no network but the loopback of this Mac.
      "(deny system-socket)",
      "(deny network*)",
      "(allow network-bind network-inbound (local ip \"*:*\"))",
      "(allow network-outbound (remote ip \"localhost:*\"))",
      "(allow network-bind network-inbound (local unix-socket \(Self.each("subpath", [own]))))",
      "(allow network-outbound (remote unix-socket \(Self.each("subpath", [own]))))",
    ]
    rules += ports.map { "(deny network-outbound (remote ip \"localhost:\($0)\"))" }
    return rules.joined(separator: "\n")
  }

  static func quoted(_ path: String) -> String {
    "\"\(path.replacing("\\", with: "\\\\").replacing("\"", with: "\\\""))\""
  }
  private static func each(_ kind: String, _ all: [String]) -> String {
    all.map { "(\(kind) \(quoted($0)))" }.joined(separator: " ")
  }

  /// Tries from inside what must not work, and that it can work at all. Its arguments: a file outside of the project, the
  /// number of our helper, and a port on which somebody listens.
  static let canary = """
    : > tmp/canary && [ -r tmp/canary ] || exit 10
    rm -f tmp/canary
    if cat "$1" > /dev/null 2>&1; then exit 11; fi
    if ( : > "$1" ) 2> /dev/null; then exit 12; fi
    if ( : > "/private/tmp/xinu-canary-$$" ) 2> /dev/null; then exit 13; fi
    if ls /Users > /dev/null 2>&1; then exit 14; fi
    if kill -0 "$2" 2> /dev/null; then exit 15; fi
    if nc -z -w 2 127.0.0.1 "$3" > /dev/null 2>&1; then exit 16; fi
    if launchctl list > /dev/null 2>&1; then exit 17; fi
    exit 0
    """
}
