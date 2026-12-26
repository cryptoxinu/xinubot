import Foundation
import HelperCore
import SQLite3

/// The lock of the one that writes to the data folder: a transaction held open on `run/writer.lock`, as the daemon takes
/// it (`daemon/src/store/lock.ts`). It goes with its process, so a crash leaves none behind. A daemon that outlived its
/// Xinu Host still has it, and nothing in the folder may be moved under that one.
final class WriterLock {
  enum Fault: Error {
    case held
    /// Nobody knows whether another one writes there.
    case unknown

    var by: HeldBy {
      switch self {
      case .held: .data
      case .unknown:
        .other(
          "The data folder of Xinu Bot could not be locked. Is the disk of this Mac full?")
      }
    }
    var failure: HelperFailure {
      switch self {
      case .held: .init(.conflict, "another Xinu Bot is using this data folder")
      case .unknown:
        .init(
          .toolFailed, "the data folder of Xinu Bot could not be locked, so nothing was changed")
      }
    }
  }

  /// Two that try in the same moment can disturb each other. Each try takes far less than a millisecond.
  private static let tries = 1000
  private let file: OpaquePointer?

  /// Nobody waits for it.
  init(_ run: RunFolder) throws(Fault) {
    var opened: OpaquePointer?
    guard let path = try? run.lockFile(),
      sqlite3_open_v2(path, &opened, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK
    else {
      sqlite3_close_v2(opened)
      throw .unknown
    }
    file = opened
    for _ in 0..<Self.tries {
      let taken = sqlite3_exec(opened, "BEGIN EXCLUSIVE", nil, nil, nil)
      if taken == SQLITE_OK { return }
      // Whoever has it lets nobody read. One that is only trying does so for an instant.
      let read = "SELECT count(*) FROM sqlite_schema"
      guard taken == SQLITE_BUSY else { break }
      if sqlite3_exec(opened, read, nil, nil, nil) == SQLITE_BUSY {
        sqlite3_close_v2(opened)
        throw .held
      }
    }
    sqlite3_close_v2(opened)
    throw .unknown
  }

  func release() { sqlite3_close_v2(file) }
}
