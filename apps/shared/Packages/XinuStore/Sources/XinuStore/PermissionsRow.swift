import GRDB
import XinuProtocol

/// The standing permissions as they were last read, so that one can be taken back while the Mac cannot be reached.
extension Store {
  public func permissions() async throws -> JSONValue? {
    try await db.read { db in
      try String.fetchOne(db, sql: "SELECT opened(json) FROM permissions").flatMap {
        try? decoded(JSONValue.self, $0)
      }
    }
  }

  public func keepPermissions(_ permissions: JSONValue) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO permissions (id, json) VALUES (1, sealed(?))",
        arguments: [try encoded(permissions)])
    }
  }
}
