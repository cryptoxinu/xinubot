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
  private struct State {
    /// The own files of a store without a disk.
    var memory: [String: Data] = [:]
    /// Added since the app started. The text that names such a file may not be written yet.
    var fresh: Set<String> = []
  }
  private let state = Mutex(State())

  init(_ folder: URL?) throws {
    own = folder?.appending(path: "files", directoryHint: .isDirectory)
    seen = folder?.appending(path: "seen", directoryHint: .isDirectory)
    viewer = (folder ?? FileManager.default.temporaryDirectory.appending(path: UUID().uuidString))
      .appending(path: "viewer", directoryHint: .isDirectory)
    // The app may have ended while the viewer was open.
    closeViewer()
    for place in [own, seen].compactMap(\.self) {
      try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    }
  }

  func read(_ sha: String) -> Data? {
    if let data = state.withLock({ $0.memory[sha] }) { return data }
    return [own, seen].compactMap { url(sha, in: $0) }.lazy.compactMap { try? Data(contentsOf: $0) }
      .first
  }

  /// Where an own file lies, or nil without a disk.
  func place(of sha: String) -> URL? {
    url(sha, in: own).flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
  }

  func holds(_ sha: String) -> Bool {
    place(of: sha) != nil || state.withLock { $0.memory[sha] != nil }
  }

  func keepOwn(_ data: Data, as sha: String) throws {
    if own == nil {
      state.withLock { $0.memory[sha] = data }
    } else if let url = url(sha, in: own) {
      try data.write(to: url, options: .atomic)
    }
    state.withLock { _ = $0.fresh.insert(sha) }
  }

  func keepSeen(_ data: Data, as sha: String) throws {
    if let url = url(sha, in: seen) { try data.write(to: url, options: .atomic) }
  }

  /// A waiting message names it now.
  func settle(_ sha: String) { state.withLock { _ = $0.fresh.remove(sha) } }

  /// It goes back into the composer, which names it in a moment.
  func freshen(_ sha: String) { state.withLock { _ = $0.fresh.insert(sha) } }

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

  func closeViewer() {
    let isAlone = own == nil
    try? FileManager.default.removeItem(at: isAlone ? viewer.deletingLastPathComponent() : viewer)
  }

  func dropAll() {
    closeViewer()
    state.withLock { $0 = State() }
    for place in [own, seen].compactMap(\.self) { try? FileManager.default.removeItem(at: place) }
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

  /// Keeps what was fetched, so that it need not be fetched again.
  public func keepSeenFile(_ data: Data, as sha: Sha256) throws {
    try files.keepSeen(data, as: sha)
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
        SELECT EXISTS (SELECT 1 FROM outbox WHERE instr(body, ?))
          OR EXISTS (SELECT 1 FROM composer WHERE instr(json, ?) OR instr(other, ?))
        """, arguments: [sha, sha, sha]) ?? false
  }

  /// At the start nothing is on its way, so a file that nothing names was left by an app that ended early.
  func dropForgottenFiles() throws {
    try db.read { db in
      for name in files.ownNames() where try !isNamed(name, db) { files.dropOwn(name) }
    }
  }
}
