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
    guard let others = others(), !others.contains(where: holds) else { return .used }
    let isEmpty = Self.parts.allSatisfy { !holds($0) }
    guard exists(Self.database) else { return isEmpty ? .empty : .used }
    return isUnused() ? .unused : .used
  }
  /// What the first start does not fill: the profiles of the agent's browser, downloads, and whatever a later
  /// lane adds. A restore that is given up removes all that lies here, so this goes aside too. Nil: nobody can say.
  private func others() -> [String]? {
    guard FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) else { return [] }
    let known = Aside.stays.union(Self.parts).union([".DS_Store"])
    return (try? Files.names(in: url, .data))?.filter {
      !known.contains($0) && !$0.hasPrefix(Self.database)
    }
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
    asks {
      $0("SELECT 1 FROM devices LIMIT 1") == false && $0("SELECT 1 FROM accounts LIMIT 1") == false
    }
  }
  /// Whether a hosted bot still says of itself that nobody has used it (R-725). Its person has paired a device with it, so
  /// it is not `unused`. The mark goes with the first thing that is kept (`noteUse` of the daemon), and a database that
  /// cannot be asked has none.
  func isNeverUsed() -> Bool {
    asks {
      $0("SELECT 1 FROM meta WHERE key = 'never_used'") == true
        && $0("SELECT 1 FROM messages WHERE source = 'owner' LIMIT 1") == false
        && $0("SELECT 1 FROM owner_state WHERE key = 'roster' LIMIT 1") == false
    }
  }
  /// Whether there is such a row; nil when nobody can say.
  private typealias HasRow = (String) -> Bool?
  private func asks(_ question: (HasRow) -> Bool) -> Bool {
    var handle: OpaquePointer?
    let path = url.appending(path: Self.database).path(percentEncoded: false)
    defer { sqlite3_close_v2(handle) }
    guard sqlite3_open_v2(path, &handle, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else {
      return false
    }
    return question { sql in
      var statement: OpaquePointer?
      defer { sqlite3_finalize(statement) }
      guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK else { return nil }
      return switch sqlite3_step(statement) {
      case SQLITE_ROW: true
      case SQLITE_DONE: false
      default: nil
      }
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
