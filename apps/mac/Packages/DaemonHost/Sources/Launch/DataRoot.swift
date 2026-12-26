import Foundation

/// The one data folder of a release. Xinu Host and the Stop tool take it from here; `dataFolder` in the daemon's
/// `main.ts` names the same one for a start without `--data`, and a test holds the two together.
public enum DataRoot {
  static let path = ["Library", "Application Support", "XinuBot"]
  /// Where `home-setup.sh` made a volume for the data of an account, it opens in here, in `<account>/data` (R-561).
  /// Only root can write above it, so nothing of the account can stand in its way or lead root elsewhere.
  static let volumes = "/Library/Application Support/XinuHome"
  public static var folder: URL { folder(volumes: URL(filePath: volumes)) }

  static func folder(volumes: URL) -> URL {
    if let account = getpwuid(getuid()).map({ String(cString: $0.pointee.pw_name) }) {
      let own = volumes.appending(path: "\(account)/data", directoryHint: .isDirectory)
      if FileManager.default.fileExists(atPath: own.path(percentEncoded: false)) { return own }
    }
    return path.reduce(URL.homeDirectory) { $0.appending(path: $1, directoryHint: .isDirectory) }
  }

  /// Where a bot's Mac lies (R-561, point 4): on a volume of its own beside that of the data, and in the data folder of an
  /// account that has no such volumes.
  static func machines(of data: URL, volumes: URL = URL(filePath: volumes)) -> MachinePlace {
    let account = data.deletingLastPathComponent()
    guard data.lastPathComponent == "data",
      account.deletingLastPathComponent().standardizedFileURL.pathComponents
        == volumes.standardizedFileURL.pathComponents
    else { return MachinePlace(kind: .data, disk: data) }
    let own = account.appending(path: "mac", directoryHint: .isDirectory)
    guard FileManager.default.fileExists(atPath: own.path(percentEncoded: false)) else {
      return MachinePlace(kind: .notMade, disk: nil)
    }
    return isClosed(own)
      ? MachinePlace(kind: .closed, disk: nil) : MachinePlace(kind: .open, disk: own)
  }

  /// Until the volume is open, an empty folder of root holds its place.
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
