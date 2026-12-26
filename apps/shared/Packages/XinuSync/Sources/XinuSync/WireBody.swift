import CryptoKit
import Foundation
import Synchronization
import XinuStore

/// What a request carries. A file stays on the disk until the way takes its next piece, so its size costs no memory.
public enum WireBody: Sendable, Equatable {
  case data(Data)
  case file(URL, size: Int)
  /// Some of the bytes of a file, as a large one goes in parts.
  case slice(URL, Range<Int>)

  init(_ file: Store.OwnFile) throws {
    switch file {
    case .disk(let url):
      self = .file(url, size: try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
    case .slice(let url, let range): self = .slice(url, range)
    case .memory(let data): self = .data(data)
    }
  }

  public var count: Int {
    switch self {
    case .data(let data): data.count
    case .file(_, let size): size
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
    case .slice(let url, let range):
      let all = try Data(contentsOf: url, options: .alwaysMapped)
      guard range.upperBound <= all.count else { throw CocoaError(.fileReadCorruptFile) }
      return Data(all[range])
    }
  }
}

/// Takes the body of an answer to the disk piece by piece, and its digest with it.
public final class BodyFile: Sendable {
  public let url: URL
  private struct State {
    var file: FileHandle?
    var hash = SHA256()
  }
  private let state: Mutex<State>

  public init(_ url: URL) throws {
    self.url = url
    try Data().write(to: url)
    state = Mutex(State(file: try FileHandle(forWritingTo: url)))
  }

  public func write(_ piece: Data) throws {
    try state.withLock { state in
      try state.file?.write(contentsOf: piece)
      state.hash.update(data: piece)
    }
  }

  /// The digest of all that was written. Nothing can be written after it.
  public func finish() throws -> String {
    try state.withLock { state in
      try state.file?.close()
      state.file = nil
      return state.hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
  }

  deinit { state.withLock { try? $0.file?.close() } }
}

#if DEBUG
  extension WireBody {
    /// For whoever plays the host in a test.
    public func whole() throws -> Data { try bytes() }
  }
#endif
