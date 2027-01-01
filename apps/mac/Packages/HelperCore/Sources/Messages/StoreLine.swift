import Foundation
import SQLite3
import XinuProtocol

/// One read-only connection to the store of Messages. It is never opened as one that cannot change: such a connection does
/// not see the newest texts, which stand beside the file until Messages writes them into it.
final class StoreLine {
  enum Value {
    case number(Int)
    case text(String)
  }
  private static let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
  /// Messages writes for a moment at a time.
  private static let patience: Int32 = 2000

  private var db: OpaquePointer?

  init(_ path: String) throws {
    let flags = SQLITE_OPEN_READONLY | SQLITE_OPEN_NOMUTEX | SQLITE_OPEN_PRIVATECACHE
    guard sqlite3_open_v2(path, &db, flags, nil) == SQLITE_OK else {
      let why = Self.why(db, path)
      sqlite3_close_v2(db)
      // `deinit` runs after this too, and must not close it a second time.
      db = nil
      throw why
    }
    sqlite3_busy_timeout(db, Self.patience)
    // What is stored is a stranger's, so nothing in the file may run a function of its own.
    sqlite3_exec(db, "PRAGMA trusted_schema=0; PRAGMA query_only=1", nil, nil, nil)
  }
  deinit { sqlite3_close_v2(db) }

  static let unreadable = HelperFailure(.toolFailed, "the store of Messages could not be read")

  /// Why the store did not open. The file is never opened beside the connection to find out: to close it again would take
  /// away the locks that this process holds on it for another answer. `sqlite3_system_errno` does not tell it either: SQLite
  /// reads that only after a line in its log, and what listens there, as in every app of macOS, leaves another number.
  private static func why(_ db: OpaquePointer?, _ path: String) -> HelperFailure {
    var facts = stat()
    guard stat(path, &facts) == 0 else {
      return switch errno {
      case ENOENT: TextStore.noStore
      case EPERM, EACCES: TextStore.noRight
      default: unreadable
      }
    }
    // The file is there, and it is opened for reading alone, so what is left is that macOS does not give it.
    let isRefused = [SQLITE_CANTOPEN, SQLITE_AUTH, SQLITE_PERM].contains(sqlite3_errcode(db))
    return isRefused ? TextStore.noRight : unreadable
  }

  /// One row of an answer. It is good only until the next one.
  struct Row {
    fileprivate let statement: OpaquePointer?
    func int(_ n: Int32) -> Int { Int(sqlite3_column_int64(statement, n)) }
    func isNull(_ n: Int32) -> Bool { sqlite3_column_type(statement, n) == SQLITE_NULL }
    func text(_ n: Int32) -> String? {
      guard let bytes = sqlite3_column_text(statement, n) else { return nil }
      return String(cString: bytes)
    }
    func data(_ n: Int32) -> Data? {
      guard let bytes = sqlite3_column_blob(statement, n) else { return nil }
      return Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, n)))
    }
  }

  /// `each` says whether to go on. Every question is one of ours; what a caller gives is bound and never part of it.
  func each(_ question: String, _ values: [Value] = [], _ each: (Row) throws -> Bool) throws {
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, question, -1, &statement, nil) == SQLITE_OK else {
      throw Self.unreadable
    }
    defer { sqlite3_finalize(statement) }
    for (n, value) in values.enumerated() {
      switch value {
      case .number(let x): sqlite3_bind_int64(statement, Int32(n + 1), Int64(x))
      case .text(let x): sqlite3_bind_text(statement, Int32(n + 1), x, -1, Self.copied)
      }
    }
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: if try !each(Row(statement: statement)) { return }
      case SQLITE_DONE: return
      default: throw Self.unreadable
      }
    }
  }

  func all<T>(_ question: String, _ values: [Value] = [], _ make: (Row) throws -> T?) throws -> [T]
  {
    var out: [T] = []
    try each(question, values) { row in
      if let one = try make(row) { out.append(one) }
      return true
    }
    return out
  }
  func first<T>(_ question: String, _ values: [Value] = [], _ make: (Row) throws -> T?) throws -> T?
  {
    var out: T?
    try each(question, values) { row in
      out = try make(row)
      return false
    }
    return out
  }
}
