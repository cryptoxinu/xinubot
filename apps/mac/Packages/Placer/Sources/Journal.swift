import Darwin
import Foundation
import HelperCore

/// What is being done, written before it is done.
struct Journal: Codable, Equatable, Sendable {
  enum Step: String, Codable, Sendable {
    case none, staged, placing, watching, good, returning, back
    var state: Placement.State { self == .returning ? .placing : .init(rawValue: rawValue)! }
  }
  var v = 1
  var step: Step
  var from: String?
  var to: String?
  var digest: String?
  var reason: PlaceFault?
  /// Since when, in milliseconds.
  var since: Int
  /// Since when the build of an earlier update is kept, while the next one gets ready.
  var kept: Int?

  init(
    _ step: Step, from: String? = nil, to: String? = nil, digest: String? = nil,
    reason: PlaceFault? = nil, since: Int = 0, kept: Int? = nil
  ) {
    self.step = step
    self.from = from
    self.to = to
    self.digest = digest
    self.reason = reason
    self.since = since
    self.kept = kept
  }
}

/// `journal.json` in the folder of this program, which belongs to root. It is replaced whole, and is on the disk before
/// the next step begins.
public struct JournalFile: Sendable {
  let folder: URL
  public init(folder: URL) { self.folder = folder }
  private var file: URL { folder.appending(path: "journal.json") }

  func read() throws -> Journal {
    let data: Data
    do {
      data = try Data(contentsOf: file)
    } catch CocoaError.fileReadNoSuchFile {
      return Journal(.none)
    } catch {
      throw PlaceFault.notPlaced
    }
    // It is never half there, so this is no trace of a crash, and nobody guesses.
    guard let j = try? JSONDecoder().decode(Journal.self, from: data), j.v == 1 else {
      throw PlaceFault.notPlaced
    }
    return j
  }

  func write(_ j: Journal) throws {
    do {
      let part = folder.appending(path: "journal.part")
      try? FileManager.default.removeItem(at: part)
      try JSONEncoder().encode(j).write(to: part)
      try flush(part)
      guard rename(part.path(percentEncoded: false), file.path(percentEncoded: false)) == 0 else {
        throw POSIXError(.init(rawValue: errno) ?? .EIO)
      }
      try flush(folder)
    } catch {
      throw isFull(error) ? PlaceFault.diskLow : PlaceFault.notPlaced
    }
  }
}

/// On the disk itself, not only in its cache.
func flush(_ url: URL) throws {
  let file = open(url.path(percentEncoded: false), O_RDONLY | O_CLOEXEC)
  guard file >= 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
  defer { close(file) }
  guard fcntl(file, F_FULLFSYNC) == 0 || fsync(file) == 0 else {
    throw POSIXError(.init(rawValue: errno) ?? .EIO)
  }
}

func isFull(_ error: any Error) -> Bool {
  switch error {
  case let e as POSIXError: e.code == .ENOSPC || e.code == .EDQUOT
  case let e as CocoaError: e.code == .fileWriteOutOfSpace
  default: false
  }
}
