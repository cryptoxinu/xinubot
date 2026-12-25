import Foundation

/// The one data folder of a release. Xinu Host and the Stop tool take it from here; `dataFolder` in the daemon's
/// `main.ts` names the same one for a start without `--data`, and a test holds the two together.
public enum DataRoot {
  static let path = ["Library", "Application Support", "XinuBot"]
  public static var folder: URL {
    path.reduce(URL.homeDirectory) { $0.appending(path: $1, directoryHint: .isDirectory) }
  }

  /// Where the data has a volume of its own, an empty folder of root holds its place until the volume is open (R-561).
  public static func isClosed(_ data: URL = folder) -> Bool {
    var facts = stat()
    return lstat(data.path(percentEncoded: false), &facts) == 0 && facts.st_uid != getuid()
  }

  /// What the daemon and every program it starts take for home, for temporary files and for caches. All of it lies
  /// under the data folder, so nothing lands in a folder that belongs to the Mac or to another account.
  static let home = ["runtimes", "home"]
  static let cache = ["runtimes", "cache"]
  static let temporary = ["tmp"]

  /// Makes them, for this account only. What is there already is left as it is; the daemon checks it.
  static func prepare(_ data: URL) throws {
    for parts in [home, cache, temporary] {
      for count in 1...parts.count {
        try FileManager.default.createDirectory(
          at: folder(parts.prefix(count), in: data), withIntermediateDirectories: true,
          attributes: [.posixPermissions: 0o700])
      }
    }
  }

  static func folder(_ parts: some Sequence<String>, in data: URL) -> URL {
    parts.reduce(data) { $0.appending(path: $1, directoryHint: .isDirectory) }
  }
}
