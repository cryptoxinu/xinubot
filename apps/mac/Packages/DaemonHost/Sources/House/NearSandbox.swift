import Foundation

/// Where `xinu-near` runs (`docs/plan/lanes/L92-near-seam.md`). It reads its own file, writes none, starts nothing, listens
/// nowhere, and dials one port over TCP and IPv4, never one of this Mac. A profile can name no address but "localhost", so
/// which device is dialled is held by the program alone.
enum NearSandbox {
  static func plan(node: String, script: String, port: Int, data: URL) -> LaunchPlan {
    let (node, script) = (SandboxText.real(node), SandboxText.real(script))
    return LaunchPlan(
      near: [node] + LaunchPlan.runtimeOptions + [script, "--port", String(port)],
      profile: profile(program: node, script: script, port: port), data: data)
  }

  static func profile(program: String, script: String, port: Int) -> String {
    let given = [
      "@PROGRAM@": SandboxText.quoted(SandboxText.real(program)),
      "@SCRIPT@": SandboxText.quoted(SandboxText.real(script)), "@PORT@": String(port),
    ]
    return given.reduce(rules) { text, one in text.replacing(one.key, with: one.value) }
  }

  /// The last rule that fits wins.
  static let rules = """
    (version 1)
    (deny default)
    (allow process-exec (literal @PROGRAM@))
    (allow sysctl-read)
    ; The arguments of other programs, and the connections of all of them (R-534).
    (deny sysctl-read (sysctl-name-prefix "kern.proc") (sysctl-name-prefix "net."))
    ; The addresses of this Mac, none of which it may dial.
    (allow sysctl-read (sysctl-name "net.routetable.0.0.3.0"))
    (deny process-info*)
    (allow process-info* (target self))
    (allow signal (target self))
    ; The serial number of this Mac. The default does not refuse it (E25).
    (deny iokit-get-properties)
    (allow file-read* (literal "/") (literal @PROGRAM@) (literal @SCRIPT@))
    (allow file-read* (subpath "/usr/lib") (subpath "/System/Library"))
    (allow file-read* (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld"))
    (allow file-read* (literal "/private/etc/localtime") (subpath "/private/var/db/timezone"))
    (allow file-read* (literal "/private/etc/ssl/openssl.cnf"))
    (allow file-read-metadata (path-ancestors @PROGRAM@) (path-ancestors @SCRIPT@))
    (allow file-read-metadata (path-ancestors "/private/etc/ssl/openssl.cnf"))
    (allow file-read-metadata (path-ancestors "/private/var/db/timezone"))
    (allow file-read-metadata (literal "/etc") (literal "/var") (literal "/tmp"))
    (allow file-read* file-write-data (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow system-socket)
    ; Of IPv4 alone: with IPv6 open too, the mapped addresses of this Mac get past the refusal. A rule with "local" in it
    ; would refuse the device as well.
    ; This Mac is asked about first: once the port fits, the system takes "localhost" for false.
    (allow network-outbound (require-all (require-not (remote tcp4 "localhost:*")) (remote tcp4 "*:@PORT@")))
    (deny network-outbound (remote tcp4 "localhost:*") (remote tcp6 "localhost:*"))
    """
}
