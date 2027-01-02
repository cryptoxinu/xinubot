import Foundation

/// The folder that the owner chose, as this Mac finds it again after a start, also when the disk got another name.
public struct BackupPlace: Codable, Sendable, Equatable {
  static let folderName = "Xinu Bot Backup"

  let bookmark: Data
  public let label: String
  /// Another disk at the same path is not this place.
  let volume: String?
  /// The daemon has not heard yet that the owner chose this place, or a new key for it. It lies in here so that it is
  /// kept together with the choice, and comes back with it.
  private(set) var owesTelling: Bool?
  /// A verified drill added a recipient the daemon has yet to read. Only its digest with the
  /// backup fingerprint belongs here. Older settings have no reminder.
  var pendingRecipientHash: String?

  init(_ folder: URL) throws {
    bookmark = try folder.bookmarkData()
    volume = try folder.resourceValues(forKeys: [.volumeUUIDStringKey]).volumeUUIDString
    label = try Self.label(of: folder)
  }
  func owing(_ owes: Bool) -> Self {
    var place = self
    place.owesTelling = owes ? true : nil
    return place
  }
  /// Also of one that is made later.
  static func label(of folder: URL) throws -> String {
    let isThere = try PathFacts(folder, .place) != nil
    let near = isThere ? folder : folder.deletingLastPathComponent()
    let disk = try near.resourceValues(forKeys: [.volumeNameKey]).volumeName ?? ""
    let name = folder.lastPathComponent
    return String((disk.isEmpty || disk == name ? name : "\(name) on \(disk)").prefix(200))
  }

  /// Nil while its disk is away, and an error when it is there and may not be read. It never asks and never mounts
  /// anything.
  func folder() throws -> URL? {
    var isStale = false
    do {
      let url = try URL(
        resolvingBookmarkData: bookmark, options: [.withoutUI, .withoutMounting],
        bookmarkDataIsStale: &isStale)
      let now = try url.resourceValues(forKeys: [.volumeUUIDStringKey])
      return now.volumeUUIDString == volume ? url : nil
    } catch CocoaError.fileReadNoPermission { throw PlaceFault.unreadable } catch { return nil }
  }

  /// In the folder itself when it is empty or holds backups already, else in one of its own inside it.
  static func root(in chosen: URL) throws -> URL {
    let own = chosen.appending(path: folderName, directoryHint: .isDirectory)
    let names = try Files.names(in: chosen, .place)
    if names.contains("format.json") { return chosen }
    // The top of a disk is never taken as a whole.
    let isDisk = try chosen.resourceValues(forKeys: [.isVolumeKey]).isVolume == true
    if names.allSatisfy({ $0.hasPrefix(".") }) && !isDisk { return chosen }
    return own
  }
}

/// Where the choice lies between two starts.
public protocol PlaceMemory: Sendable {
  func load() -> BackupPlace?
  /// Nil: none is chosen any more.
  func save(_ place: BackupPlace?)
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
  public func save(_ place: BackupPlace?) {
    UserDefaults.standard.set(place.flatMap { try? JSONEncoder().encode($0) }, forKey: Self.key)
  }
}
