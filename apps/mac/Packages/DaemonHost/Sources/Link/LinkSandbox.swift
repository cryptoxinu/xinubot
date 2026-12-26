import Darwin
import Foundation

/// Where `xinu-link` runs: it reaches the network and the daemon's two sockets, and opens no file of the owner (rule 2).
/// Whoever takes it over from outside holds the link and nothing else of this Mac.
enum LinkSandbox {
  private static let tool = "/usr/bin/sandbox-exec"
  /// What every program loads, and what looking up a name needs.
  private static let system = [
    "/usr/lib", "/System/Library", "/System/Volumes/Preboot/Cryptexes", "/private/var/db/dyld",
    "/private/var/db/timezone",
  ]
  private static let settings = [
    "/private/etc/hosts", "/private/etc/localtime", "/private/etc/resolv.conf",
    "/private/etc/ssl/cert.pem", "/private/etc/ssl/openssl.cnf", "/private/var/run/resolv.conf",
  ]
  private static let devices = ["/dev/null", "/dev/random", "/dev/urandom"]
  private static let services = [
    "com.apple.SystemConfiguration.configd", "com.apple.dnssd.service", "com.apple.trustd.agent",
  ]

  /// `loopback` is a port of this Mac that stands for the network in a test.
  static func plan(
    program: String, sockets: [String], data: URL, loopback: UInt16? = nil
  ) -> LaunchPlan {
    let program = real(program)
    let text = profile(program: program, sockets: sockets.map(real), loopback: loopback)
    return LaunchPlan(program: tool, arguments: ["-p", text, program], data: data)
  }

  /// The last rule that fits wins.
  static func profile(program: String, sockets: [String], loopback: UInt16?) -> String {
    let each = { (kind: String, all: [String]) in
      all.map { "(\(kind) \(quoted($0)))" }.joined(separator: " ")
    }
    var rules = [
      "(version 1)",
      "(deny default)",
      "(allow process-exec \(each("literal", [program])))",
      "(allow sysctl-read)",
      // What other programs were started with: arguments and environments can hold keys. The system hands them out when
      // either of the two rules lets it. `(deny default)` says nothing of `process-info`, and `(target others)` would
      // leave out whoever shares the process group (R-534).
      "(deny sysctl-read (sysctl-name-prefix \"kern.proc\"))",
      "(deny process-info*)",
      "(allow process-info* (target self))",
      "(allow signal (target self))",
      "(allow file-read* \(each("literal", ["/", program] + settings)) \(each("subpath", system)))",
      "(allow file-read-metadata \(each("path-ancestors", [program] + settings + sockets))"
        + " (literal \"/etc\") (literal \"/var\"))",
      "(allow file-read* file-write-data \(each("literal", devices)))",
      "(allow mach-lookup \(each("global-name", services)))",
      "(allow system-socket)",
      "(allow network-bind (local ip))",
      "(allow network-inbound (local ip))",
      // Other programs of this Mac listen only for this Mac, and trust whoever comes. The refusal counts only where the
      // two kinds of address are allowed by name: after a plain `(remote ip)` the system passes over it.
      // `::ffff:0.0.0.0` leads to 127.0.0.1 too, and only the address of this side shows it: the third rule. Before a
      // connection stands this side is still empty, which counts as "localhost", so the rule refuses every connection
      // that it speaks of. That is why it speaks of IPv6 alone, where that form belongs: over IPv4 the relay is reached.
      // Nor does it speak of datagrams, or the direct way over IPv6 were gone (measured on macOS 27).
      "(allow network-outbound (remote ip4 \"*:*\") (remote ip6 \"*:*\"))",
      "(deny network-outbound (remote ip4 \"localhost:*\") (remote ip6 \"localhost:*\"))",
      "(deny network-outbound (require-all (local tcp \"localhost:*\") (remote ip6 \"*:*\")))",
      "(allow network-outbound \(each("literal", ["/private/var/run/mDNSResponder"] + sockets)))",
    ]
    if let loopback {
      rules.append("(allow network-outbound (remote ip \"localhost:\(loopback)\"))")
    }
    return rules.joined(separator: "\n")
  }

  private static func quoted(_ path: String) -> String {
    "\"" + path.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"") + "\""
  }

  /// The sandbox compares real paths. A socket need not be there yet, its folder is.
  private static func real(_ path: String) -> String {
    let whole = { (path: String) -> String? in
      guard let real = realpath(path, nil) else { return nil }
      defer { free(real) }
      return String(cString: real)
    }
    if let path = whole(path) { return path }
    let url = URL(filePath: path)
    let folder = url.deletingLastPathComponent().path(percentEncoded: false)
    return whole(folder).map { "\($0)/\(url.lastPathComponent)" } ?? path
  }
}
