import GRDB
import XinuProtocol

/// The house as it was last read, so that Rooms has its names and tiles before the first answer. What the things were
/// then is shown as old.
extension Store {
  public func house() async throws -> HouseView? {
    try await db.read { db in
      try String.fetchOne(db, sql: "SELECT opened(json) FROM house").flatMap {
        try? decoded(HouseView.self, $0)
      }
    }
  }

  public func keepHouse(_ house: HouseView) async throws {
    try await db.write { db in
      try db.execute(
        sql: "INSERT OR REPLACE INTO house (id, json) VALUES (1, sealed(?))",
        arguments: [try encoded(house)])
    }
  }
}
