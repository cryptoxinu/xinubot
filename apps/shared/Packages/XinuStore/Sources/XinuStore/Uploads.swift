import Foundation
import GRDB
import XinuProtocol
import XinuSigning

/// What the messages that wait still need before they can leave.
public struct WaitingFiles: Sendable, Equatable {
  /// Files that the daemon does not have yet, in the order of the messages, each once.
  public var needed: [Sha256] = []
  /// Files of the same messages that it has.
  public var up: Set<Sha256> = []
}

extension Store {
  /// The daemon lets a device name a file for a day after its upload. An hour less leaves time for the message itself.
  static let uploadAge: Millis = 23 * 60 * 60 * 1000

  /// The bytes for an upload: a file, or the bytes themselves where nothing may lie on the disk.
  public enum OwnFile: Sendable, Equatable {
    case disk(URL)
    /// Some of the bytes of a file.
    case slice(URL, Range<Int>)
    /// All or some of the bytes of a file that lies sealed. They leave opened, and never lie so on the disk.
    case sealed(StoredFile, Range<Int>)
    case memory(Data)
  }

  /// A piece of a large file, which goes up on its own.
  public struct Part: Sendable, Equatable {
    public let sha: Sha256
    public let size: Int
    public let file: OwnFile
  }

  /// A larger file goes in parts of this size, so that a cut costs one of them and not the file.
  public static let partSize = 5 << 20

  public func ownFile(_ sha: Sha256) -> OwnFile? {
    guard let file = files.place(of: sha) else { return files.read(sha).map(OwnFile.memory) }
    return file.isSealed ? .sealed(file, 0..<file.size) : .disk(file.url)
  }

  /// The parts of a large file in their order, or none where it goes as it is.
  @concurrent public func parts(of sha: Sha256) async -> [Part] {
    let size: Int
    // One that lies open is mapped once. A sealed one is opened a part at a time.
    let part: (Range<Int>) throws -> (bytes: Data, file: OwnFile)
    switch ownFile(sha) {
    case .disk(let url):
      guard let all = try? Data(contentsOf: url, options: .alwaysMapped) else { return [] }
      size = all.count
      part = { (all[$0], .slice(url, $0)) }
    case .sealed(let file, _):
      size = file.size
      part = { (try file.bytes($0), .sealed(file, $0)) }
    case .memory(let all):
      size = all.count
      part = {
        let bytes = Data(all.dropFirst($0.lowerBound).prefix($0.count))
        return (bytes, .memory(bytes))
      }
    case .slice, nil: return []
    }
    guard size > Self.partSize else { return [] }
    let parts = try? stride(from: 0, to: size, by: Self.partSize).map { start in
      let range = start..<min(start + Self.partSize, size)
      let (bytes, file) = try part(range)
      return Part(sha: sha256Hex(bytes), size: range.count, file: file)
    }
    return parts ?? []
  }

  /// Those of the files that the daemon has from this device.
  public func areUp(_ names: [Sha256], at now: Millis) async throws -> Set<Sha256> {
    try await db.read { db in Set(try names.filter { try isUp($0, at: now, db) }) }
  }

  /// Without the bytes here the daemon has them already: the file came from another device.
  public func waitingFiles(at now: Millis) async throws -> WaitingFiles {
    try await db.write { [files] db in
      try expire(at: now, db)
      let epoch = try XinuStore.link(db).epoch
      let items = try XinuStore.outbox(
        db, where: "kind = 'message' AND state IN ('queued', 'sending') AND epoch = ?", [epoch])
      var waiting = WaitingFiles()
      for sha in items.flatMap(\.files) {
        if try isUp(sha, at: now, db) || !files.holds(sha) {
          waiting.up.insert(sha)
        } else if !waiting.needed.contains(sha) {
          waiting.needed.append(sha)
        }
      }
      return waiting
    }
  }

  /// The daemon answered that it has the file. The parts it was made of are no longer there.
  public func uploaded(
    _ sha: Sha256, from parts: [Sha256] = [], at now: Millis
  ) async throws {
    try await db.write { db in
      try forget(parts, db)
      try db.execute(
        sql: "INSERT OR REPLACE INTO uploads (sha256, at) VALUES (?, ?)", arguments: [sha, now])
    }
  }

  /// The daemon has these parts no more.
  public func forgetParts(_ parts: [Sha256]) async throws {
    try await db.write { db in try forget(parts, db) }
  }

  private func forget(_ names: [Sha256], _ db: Database) throws {
    for name in names {
      try db.execute(sql: "DELETE FROM uploads WHERE sha256 = ?", arguments: [name])
    }
  }

  /// The daemon does not know a file that it had, as after a purge or a restore. Returns whether one of them was
  /// counted as uploaded, so that bringing them once more can help.
  public func forgetUploads(of item: OutboxItem) async throws -> Bool {
    try await db.write { [files] db in
      var changed = false
      for sha in Set(item.files) where files.holds(sha) {
        try db.execute(sql: "DELETE FROM uploads WHERE sha256 = ?", arguments: [sha])
        if db.changesCount > 0 { changed = true }
      }
      return changed
    }
  }

  /// The daemon does not take a file, so no message can go that names it.
  public func refuse(naming sha: Sha256, error: ErrorCode, maxBytes: Int? = nil) async throws {
    try await db.write { db in
      try db.execute(
        sql: """
          UPDATE outbox SET state = 'refused', last_error = ?, max_bytes = ?
          WHERE kind = 'message' AND state IN ('queued', 'sending') AND instr(opened(body), ?)
          """, arguments: [error.rawValue, maxBytes, sha])
    }
  }

  /// Takes copies away that no message and no unsent text needs: the original of a picture that goes as a copy, or a
  /// file that was removed again.
  public func dropUnnamed(_ names: some Sequence<Sha256> & Sendable) async throws {
    try await db.write { [files] db in
      let free = try names.filter { try !isNamed($0, db) }
      free.forEach(files.dropOwn)
      try forgetOriginals(free, db)
    }
  }

  /// A photo that went into the vault is on this device no more, unless a message that still waits here needs it. Another
  /// talk that has the same one fetches it again.
  public func dropPhoto(_ sha: Sha256) async throws {
    try await db.write { [files] db in
      guard try !isNamed(sha, db) else { return }
      files.drop(sha)
      try forgetOriginals([sha], db)
    }
  }

  func isUp(_ sha: Sha256, at now: Millis, _ db: Database) throws -> Bool {
    try Bool.fetchOne(
      db, sql: "SELECT EXISTS (SELECT 1 FROM uploads WHERE sha256 = ? AND at > ?)",
      arguments: [sha, now - Self.uploadAge]) ?? false
  }

  /// An order waits as long as it takes, even when its files must go up again or its proof changes.
  /// What is too old, and a decision past its approval, goes no more. A permission that was taken back never grows too old:
  /// the owner relies on it, and late is better than not at all. That a device goes is never too old either: after new keys
  /// nobody would say it again, and the old one would stay on the list.
  func expire(at now: Millis, _ db: Database) throws {
    try db.execute(
      sql: """
        UPDATE outbox SET state = 'expired'
        WHERE state IN ('queued', 'sending') AND keeps_order = 0 AND (expires_at <= ?2
          OR (created_at < ?1 AND kind != 'revoke'
            AND opened(route) NOT GLOB 'POST /devices/*/revoke'))
        """, arguments: [now - OutboxLimits.age, now])
    try db.execute(sql: "DELETE FROM outbox WHERE kind = 'opening' AND state = 'expired'")
    try db.execute(sql: "DELETE FROM uploads WHERE at <= ?", arguments: [now - Self.uploadAge])
  }
}
