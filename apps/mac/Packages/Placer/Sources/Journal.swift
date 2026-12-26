import Darwin
import Foundation
import HelperCore

/// What is being done, written before it is done.
struct Journal: Codable, Equatable, Sendable {
  enum Step: String, Codable, Sendable {
    case none, staged, placing
    /// The new build lies in its place and has yet to say that it is good.
    case watching
    case good
    case returning
    /// The build of before lies in its place again, and has to say so too. The new one is kept until then.
    case returned
    case rescuing
    /// The one before does not run either, so the new one lies there and answers what it can.
    case rescue
    case back

    /// Whether something is still to be done or awaited here.
    var isOpen: Bool { ![.none, .staged, .good, .back].contains(self) }
  }
  struct Failed: Codable, Equatable, Sendable {
    var from: String?
    var to: String?
    var reason: PlaceFault
  }

  var v = 1
  var step: Step
  var from: String?
  var to: String?
  /// Which folders those builds are. One that somebody else has put there has another mark, whatever its version is.
  var fromMark: UInt64?
  var toMark: UInt64?
  var digest: String?
  var reason: PlaceFault?
  /// Somebody has quit Xinu Host in this start of the Mac, and it is not there again.
  var rests: String?
  /// Since when, in milliseconds.
  var since: Int
  /// How often neither of the two came up.
  var falls = 0
  /// While a build gets ready: the whole journal of the update before it, whose way back is still there. None or one.
  var earlier: [Journal] = []
  /// An update after this one that was not put in place.
  var failed: Failed?

  init(
    _ step: Step, from: String? = nil, to: String? = nil, reason: PlaceFault? = nil, since: Int = 0
  ) {
    self.step = step
    self.from = from
    self.to = to
    self.reason = reason
    self.since = since
  }
}

/// `journal.json` in the folder of this program, which belongs to root. It is replaced whole, and is on the disk before
/// the next step begins.
public struct JournalFile: Sendable {
  let folder: URL
  public init(folder: URL) { self.folder = folder }
  private var file: URL { folder.appending(path: "journal.json") }
  /// Bytes for nothing. They are given up when the disk is full, so that a way back can be written down.
  var spare: URL { folder.appending(path: "spare") }
  static let spareBytes = 1 << 20
  /// For tests, in which a disk is full, or cannot be read for a moment.
  var onWrite: @Sendable () throws -> Void = {}
  var onRead: @Sendable () throws -> Void = {}

  /// Lays the spare bytes there. Without them everything still works while there is room.
  func keepSpare() {
    guard !exists(spare) else { return }
    do {
      // Not noughts, which a disk may keep without any room for them.
      let bytes = Data((0..<Self.spareBytes).map { _ in UInt8.random(in: 0...255) })
      try bytes.write(to: spare)
      try flush(spare)
    } catch {
      try? FileManager.default.removeItem(at: spare)
    }
  }

  func read() throws -> Journal {
    let data: Data
    do {
      try onRead()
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
      do { try replace(j) } catch  where isFull(error) && exists(spare) {
        try FileManager.default.removeItem(at: spare)
        try flush(folder)
        try replace(j)
      }
    } catch {
      throw isFull(error) ? PlaceFault.diskLow : PlaceFault.notPlaced
    }
  }
  private func replace(_ j: Journal) throws {
    try onWrite()
    let part = folder.appending(path: "journal.part")
    try? FileManager.default.removeItem(at: part)
    try JSONEncoder().encode(j).write(to: part)
    try flush(part)
    guard rename(part.path(percentEncoded: false), file.path(percentEncoded: false)) == 0 else {
      throw POSIXError(.init(rawValue: errno) ?? .EIO)
    }
    try flush(folder)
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
