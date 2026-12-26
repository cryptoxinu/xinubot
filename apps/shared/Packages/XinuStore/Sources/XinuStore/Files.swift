import Foundation
import GRDB
import Synchronization
import XinuProtocol

/// The bytes that lie beside the database, under the same protection and named by their digest.
///
/// `own` holds the files of what the owner wrote and has not sent. A waiting message or an unsent text that names one
/// keeps it, so it does not matter what becomes of the photo it was made from. `seen` holds what was fetched to be
/// looked at.
final class Files: Sendable {
  private let own: URL?
  private let seen: URL?
  /// Copies for the viewer of the system, which opens files only. They end with the viewer, or else with the store.
  private let viewer: URL
  /// Files that are not whole yet. None outlives the store.
  private let coming: URL
  /// A store without a disk has a key that ends with it, for what lies in the last two places.
  private let seal: Seal
  private struct State {
    /// The own files of a store without a disk.
    var memory: [String: Data] = [:]
    /// Added since the app started. The text that names such a file may not be written yet.
    var fresh: Set<String> = []
  }
  private let state = Mutex(State())
  /// So much of a file is in memory at a time.
  private static let piece = 256 * 1024

  init(_ folder: URL?, _ seal: Seal = .none) throws {
    self.seal = seal
    own = folder?.appending(path: "files", directoryHint: .isDirectory)
    seen = folder?.appending(path: "seen", directoryHint: .isDirectory)
    viewer = (folder ?? FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
      .appending(path: "viewer", directoryHint: .isDirectory)
    coming = viewer.deletingLastPathComponent().appending(
      path: "coming", directoryHint: .isDirectory)
    // The app may have ended while the viewer was open, or while a file was on its way.
    closeViewer()
    try? FileManager.default.removeItem(at: coming)
    for place in [own, seen].compactMap(\.self) {
      try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    }
  }

  func read(_ sha: String) -> Data? {
    if let data = state.withLock({ $0.memory[sha] }) { return data }
    // Each place is asked once, for the file can move from the first to the second meanwhile. A lazy `compactMap` asks
    // twice, and ends the app when the second answer is another one.
    for place in [own, seen] {
      if let url = url(sha, in: place), let data = try? bytes(of: url) { return data }
    }
    return nil
  }

  /// Nil when it is not on the disk.
  func place(of sha: String) -> StoredFile? {
    for place in [own, seen] {
      if let url = url(sha, in: place), let file = StoredFile(url, seal) { return file }
    }
    return nil
  }

  func bytes(of url: URL) throws -> Data { try StoredFile.bytes(of: url, seal) }

  /// A place for a file that is on its way.
  func new() throws -> FileWriter {
    try FileManager.default.createDirectory(at: coming, withIntermediateDirectories: true)
    return try FileWriter(coming.appending(path: UUID().uuidString), seal)
  }

  /// Copies and hashes it in one go, a piece at a time. Nil when it is larger than that.
  func keepOwn(contentsOf source: URL, atMost most: Int) throws -> (sha: String, size: Int)? {
    let copy = try new()
    defer { try? FileManager.default.removeItem(at: copy.url) }
    let from = try FileHandle(forReadingFrom: source)
    defer { try? from.close() }
    var size = 0
    while let piece = try from.read(upToCount: Self.piece), !piece.isEmpty {
      size += piece.count
      guard size <= most else { return nil }
      try copy.write(piece)
    }
    let sha = try copy.finish().sha
    if own == nil {
      try keepOwn(bytes(of: copy.url), as: sha)
    } else if let url = url(sha, in: own) {
      try move(copy.url, to: url)
      state.withLock { _ = $0.fresh.insert(sha) }
    }
    return (sha, size)
  }

  func keepSeen(movedFrom source: URL, as sha: String) throws {
    if let url = url(sha, in: seen) { try move(source, to: url) }
  }

  /// In one step, also over one that is there already.
  private func move(_ source: URL, to url: URL) throws {
    guard rename(source.path(percentEncoded: false), url.path(percentEncoded: false)) == 0 else {
      throw CocoaError(.fileWriteUnknown)
    }
  }

  func keepOwn(_ data: Data, as sha: String) throws {
    if own == nil {
      state.withLock { $0.memory[sha] = data }
    } else if let url = url(sha, in: own) {
      let copy = try new()
      defer { try? FileManager.default.removeItem(at: copy.url) }
      for start in stride(from: 0, to: data.count, by: Self.piece) {
        try copy.write(data.dropFirst(start).prefix(Self.piece))
      }
      try copy.finish()
      try move(copy.url, to: url)
    }
    state.withLock { _ = $0.fresh.insert(sha) }
  }

  /// A waiting message names it now.
  func settle(_ sha: String) { state.withLock { _ = $0.fresh.remove(sha) } }

  func isFresh(_ sha: String) -> Bool { state.withLock { $0.fresh.contains(sha) } }

  /// One that cannot be removed is tried again at the next start.
  func dropOwn(_ sha: String) {
    state.withLock { $0.memory[sha] = nil }
    if let url = url(sha, in: own) { try? FileManager.default.removeItem(at: url) }
  }

  func drop(_ sha: String) {
    settle(sha)
    dropOwn(sha)
    if let url = url(sha, in: seen) { try? FileManager.default.removeItem(at: url) }
  }

  func viewerCopy(_ data: Data, named name: String) throws -> URL {
    let place = viewer.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    let url = place.appending(path: name)
    try data.write(to: url)
    return url
  }

  /// With the store go the copies of the viewer and the key.
  func close() {
    closeViewer()
    seal.forget()
  }

  func closeViewer() {
    // A store without a disk has a folder of its own for this.
    let isAlone = own == nil
    try? FileManager.default.removeItem(at: isAlone ? viewer.deletingLastPathComponent() : viewer)
  }

  func dropSeen() throws {
    guard let seen, FileManager.default.fileExists(atPath: seen.path(percentEncoded: false)) else {
      return
    }
    try FileManager.default.removeItem(at: seen)
    try FileManager.default.createDirectory(at: seen, withIntermediateDirectories: true)
  }

  func dropAll() {
    closeViewer()
    state.withLock { $0 = State() }
    for place in [own, seen, coming].compactMap(\.self) {
      try? FileManager.default.removeItem(at: place)
    }
  }

  func ownNames() -> [String] {
    own.flatMap { try? FileManager.default.contentsOfDirectory(atPath: $0.path) } ?? []
  }

  /// Only a digest names a file, so no id from outside can reach another folder.
  private func url(_ sha: String, in folder: URL?) -> URL? {
    guard sha.utf8.count == 64, sha.allSatisfy(\.isHexDigit) else { return nil }
    return folder?.appending(path: sha)
  }
}

extension Store {
  /// A file by the digest of its bytes.
  public func file(_ sha: Sha256) -> Data? { files.read(sha) }

  /// Keeps a copy of what the owner adds to a message, until that is sent or removed.
  public func keepOwnFile(_ data: Data, as sha: Sha256) throws { try files.keepOwn(data, as: sha) }

  /// The same for a file of any size, which never lies in memory. Nil when it is larger than `most`.
  public func keepOwnFile(
    contentsOf url: URL, atMost most: Int
  ) throws -> (sha: Sha256, size: Int)? {
    try files.keepOwn(contentsOf: url, atMost: most)
  }

  /// A file on the disk. Nil for one that is not here, or in a store without a disk.
  public func place(of sha: Sha256) -> StoredFile? { files.place(of: sha) }

  /// A place for a file that is on its way. Whoever asked removes what is left there.
  public func newFile() throws -> FileWriter { try files.new() }

  /// What was written there, once it is whole.
  public func bytes(ofNew url: URL) throws -> Data { try files.bytes(of: url) }

  /// Keeps what was fetched, so that it need not be fetched again.
  public func keepSeenFile(movedFrom url: URL, as sha: Sha256) throws {
    try files.keepSeen(movedFrom: url, as: sha)
  }

  public func viewerCopy(_ data: Data, named name: String) throws -> URL {
    try files.viewerCopy(data, named: name)
  }

  /// Takes waiting items out, and with them the files that nothing else unsent names. A file goes only after the rows
  /// are gone for good.
  func removeWaiting(where filter: String, _ arguments: StatementArguments, _ db: Database) throws {
    let items = try XinuStore.outbox(db, where: filter, arguments)
    guard !items.isEmpty else { return }
    try db.execute(sql: "DELETE FROM outbox WHERE \(filter)", arguments: arguments)
    let free = try items.flatMap(\.files).filter { try !files.isFresh($0) && !isNamed($0, db) }
    db.afterNextTransaction { [files] _ in free.forEach(files.dropOwn) }
  }

  /// A waiting message or an unsent text, the one from another device included, names the file.
  func isNamed(_ sha: String, _ db: Database) throws -> Bool {
    try Bool.fetchOne(
      db,
      sql: """
        SELECT EXISTS (SELECT 1 FROM outbox WHERE instr(opened(body), ?))
          OR EXISTS (SELECT 1 FROM composer WHERE instr(opened(json), ?) OR instr(opened(other), ?))
        """, arguments: [sha, sha, sha]) ?? false
  }

  /// At the start nothing is on its way, so a file that nothing names was left by an app that ended early.
  func dropForgottenFiles() throws {
    try db.read { db in
      for name in files.ownNames() where try !isNamed(name, db) { files.dropOwn(name) }
    }
  }
}
