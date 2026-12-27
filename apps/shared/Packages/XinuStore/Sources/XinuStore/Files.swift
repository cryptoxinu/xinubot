import Foundation
import GRDB
import Synchronization
import XinuProtocol

/// The bytes that lie beside the database, under the same protection and named by their digest.
///
/// `own` holds the files of what the owner wrote and has not sent. A waiting message or an unsent text that names one
/// keeps it, so it does not matter what becomes of the photo it was made from. `seen` holds what is looked at in a talk:
/// what was fetched, and what was sent from here.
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
    /// How often something was purged since the app started.
    var purges = 0
  }
  /// So many bytes of pictures and files that can be fetched again. The oldest go first.
  static let mostSeen = 1 << 30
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

  func bytes(of url: URL) throws -> Data { try StoredFile.bytes(of: url, seal) }

  /// A place for a file that is on its way.
  func new() throws -> FileWriter {
    try FileManager.default.createDirectory(at: coming, withIntermediateDirectories: true)
    return try FileWriter(coming.appending(path: UUID().uuidString), seal)
  }

  func keepSeen(movedFrom source: URL, as sha: String) throws {
    guard let url = url(sha, in: seen) else { return }
    try move(source, to: url)
    boundSeen(to: Self.mostSeen)
  }

  /// In one step, also over one that is there already.
  private func move(_ source: URL, to url: URL) throws {
    guard rename(source.path(percentEncoded: false), url.path(percentEncoded: false)) == 0 else {
      throw CocoaError(.fileWriteUnknown)
    }
  }

  /// Where an own file lies, or nil without a disk.
  func place(of sha: String) -> StoredFile? {
    url(sha, in: own).flatMap { StoredFile($0, seal) }
  }

  func holds(_ sha: String) -> Bool {
    place(of: sha) != nil || state.withLock { $0.memory[sha] != nil }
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

  /// The message that took it is with the daemon. It stays to be shown, so that it is never fetched again.
  func showSent(_ sha: String) {
    guard let from = place(of: sha)?.url, let to = url(sha, in: seen) else { return dropOwn(sha) }
    if (try? FileManager.default.moveItem(at: from, to: to)) == nil { return dropOwn(sha) }
    try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: to.path)
    boundSeen(to: Self.mostSeen)
  }

  /// The newest stays, whatever its size: somebody looks at it now.
  func boundSeen(to most: Int) {
    let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
    let all = seen.flatMap {
      try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: Array(keys))
    }
    let files = (all ?? []).map { url in
      let about = try? url.resourceValues(forKeys: keys)
      return (url, about?.fileSize ?? 0, about?.contentModificationDate ?? .distantPast)
    }
    var sum = files.reduce(0) { $0 + $1.1 }
    for (url, size, _) in files.sorted(by: { $0.2 < $1.2 }).dropLast() {
      guard sum > most else { return }
      try? FileManager.default.removeItem(at: url)
      sum -= size
    }
  }

  var purges: Int { state.withLock { $0.purges } }

  /// Takes away what `named` does not hold, for a purge says only what rows it took. `gone` are the files of those rows,
  /// also when they were added a moment ago.
  func purge(gone: Set<String>, named: Set<String>) {
    state.withLock { $0.purges += 1 }
    closeViewer()
    gone.subtracting(named).forEach(drop)
    for name in Self.names(in: seen) where !named.contains(name) { drop(name) }
    for name in ownNames() where !named.contains(name) && !isFresh(name) { dropOwn(name) }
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
    let url = try viewerPlace(named: name)
    try data.write(to: url)
    return url
  }

  /// In a folder of its own, where nothing lies yet.
  func viewerPlace(named name: String) throws -> URL {
    let place = viewer.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    return place.appending(path: Self.short(name))
  }

  /// The disk takes names of 255 bytes, and some letters take many. The ending stays, as it says what it is.
  static func short(_ name: String) -> String {
    let most = 200
    guard name.utf8.count > most else { return name }
    let ending = (name as NSString).pathExtension
    let tail = ending.isEmpty || ending.utf8.count > 20 ? "" : ".\(ending)"
    var stem = ""
    for letter in tail.isEmpty ? name : (name as NSString).deletingPathExtension {
      guard stem.utf8.count + letter.utf8.count + tail.utf8.count <= most else { break }
      stem.append(letter)
    }
    return stem + tail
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
    Self.names(in: own) + state.withLock { Array($0.memory.keys) }
  }

  private static func names(in folder: URL?) -> [String] {
    folder.flatMap { try? FileManager.default.contentsOfDirectory(atPath: $0.path) } ?? []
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

  /// How often something was purged. What was fetched meanwhile may be what went.
  public var purges: Int { files.purges }

  /// A place for a file that is on its way. Whoever asked removes what is left there.
  public func newFile() throws -> FileWriter { try files.new() }

  /// What was written there, once it is whole.
  public func bytes(ofNew url: URL) throws -> Data { try files.bytes(of: url) }

  /// Keeps what was fetched, so that it need not be fetched again. Not when a purge came since `purges` was read.
  public func keepSeenFile(movedFrom url: URL, as sha: Sha256, since purges: Int) throws {
    if files.purges == purges { try files.keepSeen(movedFrom: url, as: sha) }
  }

  public func viewerCopy(_ data: Data, named name: String) throws -> URL {
    try files.viewerCopy(data, named: name)
  }
  /// For what comes under a lock of its own and leaves this device as it came: the store puts none of its own on it.
  public func viewerPlace(named name: String) throws -> URL { try files.viewerPlace(named: name) }

  /// Takes waiting items out, and with them the files that nothing else unsent names. A file goes only after the rows
  /// are gone for good. What was sent stays to be shown.
  func removeWaiting(
    where filter: String, _ arguments: StatementArguments, areSent: Bool = false, _ db: Database
  ) throws {
    let items = try XinuStore.outbox(db, where: filter, arguments)
    guard !items.isEmpty else { return }
    try db.execute(sql: "DELETE FROM outbox WHERE \(filter)", arguments: arguments)
    let sent = Set(items.flatMap(\.files))
    let free = try sent.union(sent.flatMap { try partners(of: $0, db) })
      .filter { try !files.isFresh($0) && !isNamed($0, db) }
    try forgetOriginals(free, db)
    db.afterNextTransaction { [files] _ in
      for sha in free {
        if areSent, sent.contains(sha) { files.showSent(sha) } else { files.dropOwn(sha) }
      }
    }
  }

  /// A waiting message or an unsent text, the one from another device included, names the file, or the other one of a
  /// picture and its copy: the owner may still choose between the two.
  func isNamed(_ sha: String, _ db: Database) throws -> Bool {
    try ([sha] + partners(of: sha, db)).contains {
      try Bool.fetchOne(
        db,
        sql: """
          SELECT EXISTS (SELECT 1 FROM outbox WHERE instr(opened(body), ?1))
            OR EXISTS (SELECT 1 FROM composer WHERE instr(opened(json), ?1) OR instr(opened(other), ?1))
          """, arguments: [$0]) ?? false
    }
  }

  /// At the start nothing is on its way, so a file that nothing names was left by an app that ended early.
  func dropForgottenFiles() throws {
    try db.write { db in
      let left = try files.ownNames().filter { try !isNamed($0, db) }
      left.forEach(files.dropOwn)
      try forgetOriginals(left, db)
    }
  }
}
