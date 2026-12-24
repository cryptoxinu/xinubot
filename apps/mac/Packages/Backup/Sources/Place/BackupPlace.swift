import Foundation

/// The folder that the owner chose, as this Mac finds it again after a start, also when the disk got another name.
public struct BackupPlace: Codable, Sendable, Equatable {
  static let folderName = "Xinu Bot Backup"

  let bookmark: Data
  public let label: String
  /// Another disk at the same path is not this place.
  let volume: String?

  init(_ folder: URL) throws {
    bookmark = try folder.bookmarkData()
    let values = try folder.resourceValues(forKeys: [.volumeUUIDStringKey, .volumeNameKey])
    volume = values.volumeUUIDString
    let disk = values.volumeName ?? ""
    let name = folder.lastPathComponent
    label = String((disk.isEmpty || disk == name ? name : "\(name) on \(disk)").prefix(200))
  }

  /// Nil while its disk is away. It never asks and never mounts anything.
  func folder() -> URL? {
    var isStale = false
    guard
      let url = try? URL(
        resolvingBookmarkData: bookmark, options: [.withoutUI, .withoutMounting],
        bookmarkDataIsStale: &isStale),
      let now = try? url.resourceValues(forKeys: [.volumeUUIDStringKey]),
      now.volumeUUIDString == volume
    else { return nil }
    return url
  }

  /// In the folder itself when it is empty or holds backups already, else in one of its own inside it.
  static func root(in chosen: URL) throws -> URL {
    let files = FileManager.default
    let path = { (url: URL) in url.path(percentEncoded: false) }
    let own = chosen.appending(path: folderName, directoryHint: .isDirectory)
    if files.fileExists(atPath: path(chosen.appending(path: "format.json"))) { return chosen }
    let names = try files.contentsOfDirectory(atPath: path(chosen)).filter { !$0.hasPrefix(".") }
    // The top of a disk is never taken as a whole.
    let isDisk = try chosen.resourceValues(forKeys: [.isVolumeKey]).isVolume == true
    if names.isEmpty && !isDisk { return chosen }
    return own
  }
}

/// Where the choice lies between two starts.
public protocol PlaceMemory: Sendable {
  func load() -> BackupPlace?
  func save(_ place: BackupPlace)
}

/// Beside the port and the name of this Mac, in the settings of the app. It holds no secret.
public struct PlaceSetting: PlaceMemory {
  private static let key = "BackupPlace"
  public init() {}
  public func load() -> BackupPlace? {
    UserDefaults.standard.data(forKey: Self.key).flatMap {
      try? JSONDecoder().decode(BackupPlace.self, from: $0)
    }
  }
  public func save(_ place: BackupPlace) {
    UserDefaults.standard.set(try? JSONEncoder().encode(place), forKey: Self.key)
  }
}
