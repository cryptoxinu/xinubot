import Foundation
import GRDB
import XinuProtocol

/// What is known here of a picture or a film that the owner picked, and goes nowhere with a message.
public struct PickedOriginal: Codable, Sendable, Equatable {
  /// As it was picked.
  public let original: AttachmentBlock
  /// What goes in its place, unless the owner asks for the original. Nil when there is nothing to choose.
  public let copy: AttachmentBlock?
  /// The original tells where it was taken.
  public let hasPlace: Bool
  /// Nobody could look at whether it does, so it is taken to. Nil for one that was picked before this was told.
  public let isUnsure: Bool?
  /// The original names the camera or its owner. Nil for one that was picked before this was looked for.
  public let hasNotes: Bool?

  public init(
    original: AttachmentBlock, copy: AttachmentBlock?, hasPlace: Bool, isUnsure: Bool = false,
    hasNotes: Bool = false
  ) {
    self.original = original
    self.copy = copy
    self.hasPlace = hasPlace
    self.isUnsure = isUnsure
    self.hasNotes = hasNotes
  }
}

extension Store {
  /// It stays as long as an unsent text or a waiting message names one of the two.
  public func keepOriginal(_ picked: PickedOriginal) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO originals (sha256, copy, json) VALUES (?, ?, sealed(?))",
        arguments: [picked.original.blob, picked.copy?.blob, try encoded(picked)])
    }
  }

  /// Those of these files, by the digest of either of the two.
  public func originals(of names: [Sha256]) async throws -> [Sha256: PickedOriginal] {
    try await db.read { db in
      var found: [Sha256: PickedOriginal] = [:]
      for sha in Set(names) {
        found[sha] = try String.fetchOne(
          db,
          sql: "SELECT opened(json) FROM originals WHERE sha256 = ?1 OR copy = ?1 LIMIT 1",
          arguments: [sha]
        ).map { try decoded(PickedOriginal.self, $0) }
      }
      return found
    }
  }

  /// The other one of a picture and its copy.
  func partners(of sha: String, _ db: Database) throws -> [String] {
    try String.fetchAll(
      db,
      sql: """
        SELECT copy FROM originals WHERE sha256 = ?1 AND copy IS NOT NULL
        UNION SELECT sha256 FROM originals WHERE copy = ?1
        """, arguments: [sha])
  }

  func forgetOriginals(_ names: some Sequence<String>, _ db: Database) throws {
    for sha in names {
      try db.execute(
        sql: "DELETE FROM originals WHERE sha256 = ?1 OR copy = ?1", arguments: [sha])
    }
  }
}
