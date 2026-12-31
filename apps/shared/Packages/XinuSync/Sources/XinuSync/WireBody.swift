import Foundation
import Synchronization
import XinuStore

/// What a request carries. A file stays on the disk until the way takes its next piece, so its size costs no memory.
public enum WireBody: Sendable, Equatable {
  case data(Data)
  case file(URL, size: Int)
  /// A file of the store that is opened piece by piece as it leaves.
  case sealed(StoredFile)
  /// Some of the bytes of a file, as a large one goes in parts.
  case slice(URL, Range<Int>)

  init(_ file: Store.OwnFile) throws {
    switch file {
    case .disk(let url):
      self = .file(url, size: try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
    case .slice(let url, let range): self = .slice(url, range)
    case .sealed(let file, let range) where range.count == file.size: self = .sealed(file)
    // A part is small enough for the memory.
    case .sealed(let file, let range): self = .data(try file.bytes(range))
    case .memory(let data): self = .data(data)
    }
  }

  public var count: Int {
    switch self {
    case .data(let data): data.count
    case .file(_, let size): size
    case .sealed(let file): file.size
    case .slice(_, let range): range.count
    }
  }

  public var isEmpty: Bool { count == 0 }

  /// The bytes in their order, so many at a time. The next ones are read once `take` is done with these.
  public func pieces(of most: Int, _ take: (Data) async throws -> Void) async throws {
    switch self {
    case .data(let data):
      var rest = data[...]
      while !rest.isEmpty {
        try await take(Data(rest.prefix(most)))
        rest = rest.dropFirst(most)
      }
    case .file(let url, let size): try await Self.read(url, 0..<size, most, take)
    case .sealed(let file): try await file.pieces(of: most, take)
    case .slice(let url, let range): try await Self.read(url, range, most, take)
    }
  }

  private static func read(
    _ url: URL, _ range: Range<Int>, _ most: Int, _ take: (Data) async throws -> Void
  ) async throws {
    let file = try FileHandle(forReadingFrom: url)
    defer { try? file.close() }
    try file.seek(toOffset: UInt64(range.lowerBound))
    var left = range.count
    while left > 0 {
      // Its length was said before the first byte, so one that became shorter meanwhile cannot be sent.
      guard let piece = try file.read(upToCount: min(most, left)), !piece.isEmpty else {
        throw CocoaError(.fileReadCorruptFile)
      }
      left -= piece.count
      try await take(piece)
    }
  }

  /// All of it in memory, for a way that takes files only whole.
  func bytes() throws -> Data {
    switch self {
    case .data(let data): return data
    case .file(let url, _): return try Data(contentsOf: url, options: .alwaysMapped)
    case .sealed(let file): return try file.bytes()
    case .slice(let url, let range):
      let all = try Data(contentsOf: url, options: .alwaysMapped)
      guard range.upperBound <= all.count else { throw CocoaError(.fileReadCorruptFile) }
      return Data(all[range])
    }
  }
}

/// Takes the body of an answer to the disk piece by piece, and its digest with it.
public final class BodyFile: Sendable {
  private let writer: FileWriter
  /// So many of the bytes that come now are here already.
  private let known = Mutex(0)
  private let allowance = Mutex((limit: Int?.none, expected: Int?.none))

  /// On a new network even the part on disk counts against the new allowance.
  func limit(to maximum: Int?) throws {
    let total = allowance.withLock {
      $0.limit = maximum
      return $0.expected
    }
    let count = max(size, total ?? 0)
    if let maximum, count > maximum { throw AnswerTooLarge(size: count) }
  }

  public func expectBody(_ length: Int, status: Int) throws {
    let offset = status == 206 ? writer.size : 0
    guard length >= 0, length <= Int.max - offset else { throw DaemonError.unreadable }
    let total = offset + length
    let limit = allowance.withLock {
      $0.expected = total
      return $0.limit
    }
    if let limit, total > limit { throw AnswerTooLarge(size: total) }
  }

  public convenience init(_ url: URL) throws { self.init(try FileWriter(url)) }
  init(_ writer: FileWriter) { self.writer = writer }

  public var url: URL { writer.url }
  /// Its bytes may lie nowhere else on the disk, not even on their way.
  var isSealed: Bool { writer.isSealed }

  /// How many bytes are here.
  var size: Int { writer.size }

  /// Before the body of each good answer. A file that broke off goes on: with 206 the rest comes, and with any other the
  /// whole file once more.
  public func begins(_ status: Int) {
    let size = status == 206 ? 0 : writer.size
    known.withLock { $0 = size }
  }

  public func write(_ piece: Data) throws {
    let old = known.withLock { known in
      let old = min(known, piece.count)
      known -= old
      return old
    }
    guard old < piece.count else { return }
    let count = writer.size + (piece.count - old)
    if let limit = allowance.withLock({ $0.limit }), count > limit {
      throw AnswerTooLarge(size: count)
    }
    try writer.write(old == 0 ? piece : Data(piece.dropFirst(old)))
  }

  /// The digest of all that was written. Nothing can be written after it.
  public func finish() throws -> String { try writer.finish().sha }
}

#if DEBUG
  extension WireBody {
    /// For whoever plays the host in a test.
    public func whole() throws -> Data { try bytes() }
  }
#endif
