import Foundation

/// The one data folder of a release. Xinu Host and the Stop tool take it from here; `dataFolder` in the daemon's
/// `main.ts` names the same one, and a test holds the two together.
public enum DataRoot {
  static let path = ["Library", "Application Support", "XinuBot"]
  public static var folder: URL {
    path.reduce(URL.homeDirectory) { $0.appending(path: $1, directoryHint: .isDirectory) }
  }
}
