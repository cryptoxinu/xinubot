import GRDB
import XinuProtocol

/// The day as it was last read, so that it is there with no network, with its age.
extension Store {
  public func today() async throws -> Today? {
    try await db.read { db in
      try String.fetchOne(db, sql: "SELECT opened(json) FROM today").flatMap {
        try? decoded(Today.self, $0)
      }
    }
  }

  public func keepToday(_ today: Today) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO today (id, json) VALUES (1, sealed(?))",
        arguments: [try encoded(today)])
    }
  }
}
