import Darwin
import Foundation

/// What the profiles of our sandboxes have in common.
enum SandboxText {
  static let tool = "/usr/bin/sandbox-exec"
  /// What every program loads.
  static let system = [
    "/usr/lib", "/System/Library", "/System/Volumes/Preboot/Cryptexes", "/private/var/db/dyld",
    "/private/var/db/timezone",
  ]
  static let devices = ["/dev/null", "/dev/random", "/dev/urandom"]

  static func quoted(_ text: String) -> String {
    "\"" + text.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"") + "\""
  }
  static func each(_ kind: String, _ all: [String]) -> String {
    all.map { "(\(kind) \(quoted($0)))" }.joined(separator: " ")
  }

  /// The sandbox compares real paths. The last part need not be there yet, its folder is.
  static func real(_ path: String) -> String {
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
