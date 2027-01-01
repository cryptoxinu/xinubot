import Foundation

/// Where `xinu-link` runs: it reaches the network and the daemon's two sockets, and opens no file of the owner (rule 2).
/// Whoever takes it over from outside holds the link and nothing else of this Mac.
enum LinkSandbox {
  /// What looking up a name needs.
  private static let settings = [
    "/private/etc/hosts", "/private/etc/localtime", "/private/etc/resolv.conf",
    "/private/etc/ssl/cert.pem", "/private/etc/ssl/openssl.cnf", "/private/var/run/resolv.conf",
  ]
  private static let services = [
    "com.apple.SystemConfiguration.configd", "com.apple.dnssd.service", "com.apple.trustd.agent",
  ]

  /// `loopback` is a port of this Mac that stands for the network in a test.
  static func plan(
    program: String, sockets: [String], data: URL, loopback: UInt16? = nil
  ) -> LaunchPlan {
    let program = SandboxText.real(program)
    let text = profile(program: program, sockets: sockets.map(SandboxText.real), loopback: loopback)
    return LaunchPlan(program: SandboxText.tool, arguments: ["-p", text, program], data: data)
  }

  /// The last rule that fits wins.
  static func profile(program: String, sockets: [String], loopback: UInt16?) -> String {
    let each = SandboxText.each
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
      "(allow file-read* \(each("literal", ["/", program] + settings)) \(each("subpath", SandboxText.system)))",
      "(allow file-read-metadata \(each("path-ancestors", [program] + settings + sockets))"
        + " (literal \"/etc\") (literal \"/var\"))",
      "(allow file-read* file-write-data \(each("literal", SandboxText.devices)))",
      "(allow mach-lookup \(each("global-name", services)))",
      "(allow system-socket)",
      "(allow network-bind (local ip))",
      "(allow network-inbound (local ip))",
      // Other programs of this Mac listen only for this Mac, and trust whoever comes. The refusal counts only where the
      // two kinds of address are allowed by name: after a plain `(remote ip)` the system passes over it.
      // `::ffff:0.0.0.0` leads to 127.0.0.1 too, and only the address of this side shows it: the third rule. Before a
      // connection stands this side is still empty, which counts as "localhost", so the rule refuses every connection
      // that it speaks of. That is why it speaks of IPv6 alone, where that form belongs: over IPv4 the relay is reached.
      // Apply the same restriction to IPv6 datagrams. Direct traffic and relays use IPv4 (R-716).
      "(allow network-outbound (remote ip4 \"*:*\") (remote ip6 \"*:*\"))",
      "(deny network-outbound (remote ip4 \"localhost:*\") (remote ip6 \"localhost:*\"))",
      "(deny network-outbound (require-all (local tcp \"localhost:*\") (remote ip6 \"*:*\")))",
      "(deny network-outbound (require-all (local udp6 \"localhost:*\") (remote udp6 \"*:*\")))",
      "(allow network-outbound \(each("literal", ["/private/var/run/mDNSResponder"] + sockets)))",
    ]
    if let loopback {
      rules.append("(allow network-outbound (remote ip \"localhost:\(loopback)\"))")
    }
    return rules.joined(separator: "\n")
  }
}
