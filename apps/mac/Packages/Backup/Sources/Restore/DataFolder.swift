import Foundation
import HelperCore
import SQLite3

/// Whether the data folder can take a restore. What lies there may be the only copy of what it is, so in doubt it stays.
struct DataFolder: Sendable {
  let url: URL

  enum State: Equatable {
    case empty
    /// The first start of Xinu Bot has made its files, and no device ever talked to it.
    case unused
    case used
  }

  private static let parts = ["blobs", "home", "ledger"]
  private static let database = "xinu.db"

  /// Only while no daemon runs, as that one holds the database for itself.
  func state() -> State {
    let isEmpty = Self.parts.allSatisfy { !holds($0) }
    guard exists(Self.database) else { return isEmpty ? .empty : .used }
    return isUnused() ? .unused : .used
  }

  /// The database goes last: a crash before that leaves what is known as unused.
  func clearUnused() throws {
    guard state() == .unused else { throw Self.inUse }
    for name in Self.parts + ["-wal", "-shm", ""].map({ Self.database + $0 }) where exists(name) {
      try FileManager.default.removeItem(at: url.appending(path: name))
    }
  }
  static let inUse = HelperFailure(.conflict, "this Mac already holds an Xinu Bot")

  private func isUnused() -> Bool {
    var handle: OpaquePointer?
    let path = url.appending(path: Self.database).path(percentEncoded: false)
    defer { sqlite3_close_v2(handle) }
    guard sqlite3_open_v2(path, &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      return false
    }
    return ["devices", "accounts"].allSatisfy { table in
      var statement: OpaquePointer?
      defer { sqlite3_finalize(statement) }
      return sqlite3_prepare_v2(handle, "SELECT 1 FROM \(table) LIMIT 1", -1, &statement, nil)
        == SQLITE_OK && sqlite3_step(statement) == SQLITE_DONE
    }
  }
  private func exists(_ name: String) -> Bool {
    FileManager.default.fileExists(atPath: url.appending(path: name).path(percentEncoded: false))
  }
  private func holds(_ name: String) -> Bool {
    let path = url.appending(path: name).path(percentEncoded: false)
    guard exists(name) else { return false }
    // A folder that cannot be read is not an empty one.
    return (try? FileManager.default.contentsOfDirectory(atPath: path))?.isEmpty != true
  }
}
