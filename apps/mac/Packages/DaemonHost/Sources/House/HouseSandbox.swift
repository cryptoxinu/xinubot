import Foundation

/// Where `xinu-house` runs (R-462, point 8). macOS lends it every permission of this app, and it reads what devices send: so
/// it reads its own files and `house/`, writes `house/` alone, and sends and hears datagrams. There is no TCP in either
/// direction, no other program, and no service of the system at all, not even the one that knows names.
///
/// A profile cannot name the networks of a home. Which address is reached is up to the dialer (R-628), but for this Mac's
/// own: "localhost" stands for every address that it has, so no program here is reached by the one of the home either.
enum HouseSandbox {
  static func profile(program: String, script: String, house: String) -> String {
    let given = ["@PROGRAM@": program, "@SCRIPT@": script, "@HOUSE@": house]
    return given.reduce(rules) { text, one in
      text.replacing(one.key, with: LinkSandbox.quoted(LinkSandbox.real(one.value)))
    }
  }

  /// The last rule that fits wins. `spikes/E25/profile.ts` takes the text from here, so what E25 tries is what ships.
  static let rules = """
    (version 1)
    (deny default)
    (allow process-exec (literal @PROGRAM@))
    (allow sysctl-read)
    ; The arguments of other programs, and the connections of all of them (R-534).
    (deny sysctl-read (sysctl-name-prefix "kern.proc") (sysctl-name-prefix "net."))
    (allow sysctl-read (sysctl-name "net.routetable.0.0.3.0"))
    (deny process-info*)
    (allow process-info* (target self))
    (allow signal (target self))
    ; The serial number of this Mac. The default does not refuse it.
    (deny iokit-get-properties)
    (allow file-read* (literal "/") (literal @PROGRAM@) (literal @SCRIPT@))
    (allow file-read* (subpath "/usr/lib") (subpath "/System/Library"))
    (allow file-read* (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld"))
    (allow file-read* (subpath "/private/etc/localtime") (subpath "/private/var/db/timezone"))
    (allow file-read* (literal "/private/etc/ssl/openssl.cnf"))
    (allow file-read-metadata (path-ancestors @PROGRAM@) (path-ancestors @SCRIPT@) (path-ancestors @HOUSE@))
    (allow file-read-metadata (path-ancestors "/private/etc/ssl/openssl.cnf"))
    (allow file-read-metadata (path-ancestors "/private/var/db/timezone"))
    (allow file-read-metadata (literal "/etc") (literal "/var") (literal "/tmp"))
    (allow file-read* file-write-data (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-read* file-write* file-link (subpath @HOUSE@))
    ; A file has the mode with which it was made. The rule for "runs as its owner" alone does not stop a change of it.
    (deny file-write-mode file-write-setugid file-write-flags file-write-acl file-mknod file-clone)
    ; Nothing that was written into the folder becomes code.
    (deny file-map-executable)
    (allow file-map-executable (literal @PROGRAM@) (subpath "/usr/lib") (subpath "/System/Library"))
    (allow file-map-executable (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/private/var/db/dyld"))
    (deny process-exec (subpath @HOUSE@))
    (allow system-socket)
    (allow network-bind (local udp "*:*"))
    (allow network-inbound (local udp "*:*"))
    (allow network-outbound (remote udp4 "*:*") (remote udp6 "*:*"))
    (deny network-outbound (remote udp4 "localhost:*") (remote udp6 "localhost:*"))
    """
}
