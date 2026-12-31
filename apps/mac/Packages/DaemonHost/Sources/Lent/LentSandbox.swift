import Foundation

/// Where a command runs on a Mac that is lent (R-730, point 6): the lent folder, a folder for scraps, and the programs of this
/// Mac. No network, no service and no other process. After the rules of the daemon's own shell (`tools/shell/profile.ts`).
enum LentSandbox {
  private static let programs = [
    "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/libexec", "/System/Library/Frameworks",
  ]
  /// What the owner has added for the command line. Only the programs: beside them lie data and settings.
  private static let added = ["/opt/homebrew", "/usr/local"].flatMap { place in
    ["bin", "sbin", "lib", "libexec", "opt", "Cellar", "Frameworks", "share"].map {
      "\(place)/\($0)"
    }
  }
  private static let developer = [
    "/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer",
  ]
  private static let settings = [
    "/private/etc/localtime", "/private/var/db/timezone", "/private/etc/shells",
    "/private/etc/paths", "/private/var/select", "/private/var/db/dyld",
    "/private/etc/ssl/openssl.cnf", "/private/etc/ssl/cert.pem",
  ]
  /// Each would act outside of the sandbox.
  private static let never = [
    "/usr/bin/open", "/usr/bin/osascript", "/usr/bin/security", "/bin/launchctl",
    "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/sbin/screencapture", "/usr/bin/crontab",
    "/usr/bin/at", "/usr/bin/batch", SandboxText.tool, "/usr/bin/sudo", "/usr/bin/su",
    "/usr/bin/login", "/usr/bin/pbpaste", "/usr/bin/pbcopy",
  ]
  /// Names under which programs keep keys, wherever they lie.
  static let secret = [
    "ssh", "aws", "gnupg", "kube", "docker", "netrc", "npmrc", "pypirc", "env", "git-credentials",
  ]

  /// Both are real paths. The last rule that fits wins.
  static func profile(folder: String, scraps: String) -> String {
    let own = [folder, scraps]
    let read = programs + ["/usr/lib", "/usr/share", "/System"] + added + developer
    let hidden = secret.map { "(regex #\"/[.]\(anyCase($0))([.][^/]*)?(/|$)\")" }
      .joined(separator: " ")
    return [
      "(version 1)",
      "(deny default)",
      "(allow process-fork)",
      "(allow sysctl-read)",
      // The arguments of other programs, the connections of all of them, and the number of this Mac.
      "(deny sysctl-read (sysctl-name-prefix \"kern.proc\") (sysctl-name-prefix \"net.\"))",
      "(deny sysctl-read (sysctl-name \"kern.uuid\"))",
      "(deny process-info*)",
      "(allow process-info* (target same-sandbox))",
      "(deny iokit-get-properties)",
      "(allow signal (target same-sandbox))",
      "(allow file-read* (literal \"/\") \(SandboxText.each("subpath", read)))",
      // The whole data volume has a second name in there.
      "(deny file-read* (subpath \"/System/Volumes\"))",
      "(allow file-read* (subpath \"/System/Volumes/Preboot/Cryptexes\"))",
      "(allow file-read* \(SandboxText.each("subpath", settings)))",
      "(allow file-read* file-write-data \(SandboxText.each("literal", SandboxText.devices)))",
      "(allow file-read* file-write-data (literal \"/dev/zero\") (subpath \"/dev/fd\"))",
      "(allow file-read-metadata (literal \"/etc\") (literal \"/tmp\") (literal \"/var\"))",
      "(allow file-read-metadata \(SandboxText.each("path-ancestors", own + settings + added + developer)))",
      "(allow file-read* file-write* \(SandboxText.each("subpath", own)))",
      // The folder itself stays, under its name.
      "(deny file-write-unlink file-write-create \(SandboxText.each("literal", own)))",
      "(deny file-clone)",
      "(deny file-write-flags file-write-acl file-write-setugid file-mknod)",
      "(allow process-exec \(SandboxText.each("subpath", programs + added + developer + own)))",
      "(deny process-exec \(SandboxText.each("literal", never)))",
      "(deny file-read* file-write* file-link process-exec \(hidden))",
      // With these a program would leave the group that ends as one, or stay in memory after it.
      "(deny syscall-unix (syscall-number SYS_setsid) (syscall-number SYS_setpgid) (syscall-number SYS_shmget) (syscall-number SYS_semget) (syscall-number SYS_msgget))",
    ].joined(separator: "\n")
  }

  /// The sandbox knows no "ignore case", and the disk does.
  private static func anyCase(_ name: String) -> String {
    name.map { $0.isLetter ? "[\($0)\($0.uppercased())]" : "[\($0)]" }.joined()
  }
}
