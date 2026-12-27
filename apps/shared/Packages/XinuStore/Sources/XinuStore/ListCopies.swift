import Foundation
import GRDB
import XinuProtocol

/// A list as a page read it last, and when that was asked. It says how things were then, and nothing is signed, started or
/// stopped by it.
public struct ListCopy: Sendable, Equatable {
  public let json: Data
  public let readAt: Millis

  public init(json: Data, readAt: Millis) { (self.json, self.readAt) = (json, readAt) }

  /// Nil when an earlier build of this app wrote it in another form.
  public func read<Value: Decodable>(as type: Value.Type) -> Value? {
    try? JSONDecoder().decode(type, from: json)
  }

  /// A long list takes a while to write and to read, so whoever asks on the main actor asks here. Nil: it has a value that
  /// cannot be written.
  @concurrent nonisolated public static func written<Value: Encodable & Sendable>(
    _ value: Value, readAt: Millis
  ) async -> ListCopy? {
    (try? JSONEncoder().encode(value)).map { ListCopy(json: $0, readAt: readAt) }
  }

  @concurrent nonisolated public func opened<Value: Decodable & Sendable>(
    as type: Value.Type
  ) async -> Value? { read(as: type) }
}

/// What a page shows before the first answer and without one: the routines, and the tasks between bots.
extension Store {
  public func list(_ name: String) async throws -> ListCopy? {
    try await db.read { db in
      try Row.fetchOne(
        db, sql: "SELECT opened(json) AS json, at FROM lists WHERE opened(name) = ?",
        arguments: [name]
      ).map { ListCopy(json: Data(($0["json"] as String).utf8), readAt: $0["at"]) }
    }
  }

  /// `asked`: where this device stood when it asked. False: something was removed since then that the list may still
  /// have, or the Mac came back from a backup, so it is not kept and has to be read again.
  @discardableResult
  public func keepList(_ copy: ListCopy, as name: String, asked before: Link) async throws -> Bool {
    let json = String(decoding: copy.json, as: UTF8.self)
    return try await db.write { db in
      let now = try XinuStore.link(db)
      guard now.epoch == before.epoch, now.ledgerN == before.ledgerN else { return false }
      // That of a routine or a bot which is gone is read by nobody again.
      try db.execute(
        sql: "DELETE FROM lists WHERE opened(name) = ? OR at < ?",
        arguments: [name, copy.readAt - Self.offlineLimit])
      try db.execute(
        sql: "INSERT INTO lists (name, at, json) VALUES (sealed(?), ?, sealed(?))",
        arguments: [name, copy.readAt, json])
      return true
    }
  }
}

/// A list names what it is about in words, and not by the ids that a removal has. So all of them go, and each is read
/// again when somebody looks at it.
func dropLists(_ db: Database) throws { try db.execute(sql: "DELETE FROM lists") }
