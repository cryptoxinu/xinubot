import Foundation

extension URL {
  /// Where tests write. `temporaryDirectory` is on the Mac's own disk whatever `TMPDIR` says, and a test that is cut
  /// leaves there what it wrote.
  public static var forTests: URL {
    let given = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
    return given.isEmpty ? .temporaryDirectory : URL(filePath: given, directoryHint: .isDirectory)
  }
}
