import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// What went wrong with the place for backups, in the words of the daemon's `BackupTrouble`.
enum PlaceFault {
  static let missing = make(
    .toolFailed, "destination_missing", "the place for backups is not there")
  static let full = make(.diskLow, "destination_full", "the place for backups is full")
  static let notAsWritten = make(
    .toolFailed, "not_as_written", "the place for backups does not hold what was written there")
  static let unreadable = make(
    .toolFailed, "destination_unreadable",
    "this disk could not be read or written. Connect it again, or look for a question of macOS on this Mac's screen"
  )
  static let silent = make(
    .timeout, "destination_silent",
    "this disk does not answer. macOS may be asking for permission on this Mac's screen")
  static let noFile = HelperFailure(.notFound, "the backup has no such file")

  private static func make(_ code: ErrorCode, _ reason: String, _ text: String) -> HelperFailure {
    HelperFailure(code, text, details: ["reason": .string(reason)])
  }
}

/// The folder that the owner chose, by the same rules as `FolderDestination` of the daemon. Its files are sealed before
/// they come here.
struct FolderPlace: Sendable {
  /// Nil while the disk is away.
  let root: URL?
  let data: URL
  /// The names in a folder, for a test of a disk that fails in the middle.
  var names: @Sendable (URL) throws -> [String] = { try Files.names(in: $0, .place) }

  /// A disk that is away and one that cannot be read are two answers.
  private func present() throws -> URL {
    do {
      guard let root, try PathFacts(root, .place)?.isFolder == true else {
        throw PlaceFault.missing
      }
      return root
    } catch let fault as FileFault {
      throw [ENXIO, ENODEV].contains(fault.number) ? PlaceFault.missing : PlaceFault.unreadable
    }
  }

  func stat() throws -> BackupStat {
    let root: URL
    do { root = try present() } catch let fault as HelperFailure where fault == PlaceFault.missing {
      return BackupStat(present: false, freeBytes: .null, sameVolumeAsData: false)
    }
    // One that is there and opens for nobody is said now, and not at the end of a night.
    _ = try guarded { try names(root) }
    var facts = statfs()
    guard Files.again({ statfs(root.path(percentEncoded: false), &facts) }) == 0 else {
      throw PlaceFault.unreadable
    }
    return BackupStat(
      present: true, freeBytes: .value(Int(facts.f_bavail) * Int(facts.f_bsize)),
      sameVolumeAsData: try guarded { try Disk.goes(root, with: data) })
  }

  /// Everything that is there or an error, as the daemon removes what no listed set needs. A file that is not whole yet
  /// has another name, so it is not among them.
  func list(_ prefix: String) throws -> [BackupFile] {
    let root = try present()
    return try guarded {
      var folders = [""]
      if Self.meet("sets/", prefix) {
        folders += try inside("sets", of: root).filter { SetName($0) != nil }.map { "sets/\($0)/" }
      }
      var found = try folders.flatMap { folder in
        try names(root.appending(path: folder)).map { folder + $0 }
      }
      if Self.meet("blobs/", prefix) {
        found += try inside("blobs", of: root).map { "blobs/\($0)" }
      }
      return try found.filter { $0.hasPrefix(prefix) && StoredName.isOurs($0) }.sorted()
        .compactMap { name in
          let facts = try PathFacts(root.appending(path: name), .place, followsLinks: false)
          // It was there a moment ago.
          guard let facts else { throw FileFault(side: .place, number: ENOENT) }
          return facts.isFile ? BackupFile(name: name, size: facts.size) : nil
        }
    }
  }
  /// One of the two folders that a first backup makes. Until then it is empty.
  private func inside(_ folder: String, of root: URL) throws -> [String] {
    let url = root.appending(path: folder)
    guard try PathFacts(url, .place, followsLinks: false) != nil else {
      // Not when the whole disk has just gone.
      _ = try present()
      return []
    }
    return try names(url)
  }

  func put(_ name: String, from outbox: URL) throws -> BackupStored {
    let (root, path) = try at(name)
    // One name for each kind, so that what a crash leaves is written over and never piles up.
    let kind = name.hasPrefix("blobs/") ? "blob" : path.lastPathComponent
    let part = root.appending(path: ".part-\(kind)")
    return try guarded {
      do {
        try Files.remove(part, .place)
        let sent = try Files.copy(outbox, .data, part, .place)
        let folder = path.deletingLastPathComponent()
        let isNew = mkdir(folder)
        try Files.rename(part, path, .place)
        try Files.flush(folder: folder, .place)
        if isNew { try Files.flush(folder: root, .place) }
        guard try Files.digest(path, .place) == sent else { throw PlaceFault.notAsWritten }
        return sent
      } catch {
        try? Files.remove(part, .place)
        throw error
      }
    }
  }

  func get(_ name: String, to inbox: URL) throws -> BackupStored {
    let (_, path) = try at(name)
    return try guarded {
      do {
        // What an earlier try left.
        try Files.remove(inbox, .data)
        return try Files.copy(path, .place, inbox, .data)
      } catch let fault as FileFault where fault == FileFault(side: .place, number: ENOENT) {
        _ = try present()
        throw PlaceFault.noFile
      } catch {
        try? Files.remove(inbox, .data)
        throw error
      }
    }
  }

  func remove(_ name: String) throws {
    let (_, path) = try at(name)
    try guarded {
      try Files.remove(path, .place)
      // The folder of a set goes with its last file. One that still holds something stays.
      if name.hasPrefix("sets/") {
        _ = rmdir(path.deletingLastPathComponent().path(percentEncoded: false))
      }
    }
  }

  private func at(_ name: String) throws -> (root: URL, path: URL) {
    guard StoredName.isOurs(name) else {
      throw HelperFailure(.invalidArgument, "no file of a backup has this name")
    }
    let root = try present()
    return (root, root.appending(path: name))
  }

  /// A disk that is pulled out fails in many ways, and a full one here is not the disk of the data.
  private func guarded<T>(_ work: () throws -> T) throws -> T {
    do {
      return try work()
    } catch let fault as FileFault {
      let isFull = [ENOSPC, EDQUOT].contains(fault.number)
      switch fault.side {
      case .data:
        throw isFull
          ? HelperFailure(.diskLow, "the disk of this Mac is full")
          : HelperFailure(.toolFailed, "a file of the backup folder here failed (\(fault.number))")
      case .place:
        if isFull { throw PlaceFault.full }
        _ = try present()
        throw PlaceFault.unreadable
      }
    }
  }

  private func mkdir(_ folder: URL) -> Bool {
    Darwin.mkdir(folder.deletingLastPathComponent().path(percentEncoded: false), 0o700)
    return Darwin.mkdir(folder.path(percentEncoded: false), 0o700) == 0
  }
  private static func meet(_ a: String, _ b: String) -> Bool { a.hasPrefix(b) || b.hasPrefix(a) }
}

/// Whether two folders are lost together.
enum Disk {
  static func goes(_ place: URL, with data: URL) throws(FileFault) -> Bool {
    let isSame = try PathFacts(place, .place)?.device == PathFacts(data, .data)?.device
    // Another volume of the disk that is built into the Mac is no better than the same one.
    let values = try? place.resourceValues(forKeys: [.volumeIsInternalKey])
    return isSame || values?.volumeIsInternal == true
  }
}
