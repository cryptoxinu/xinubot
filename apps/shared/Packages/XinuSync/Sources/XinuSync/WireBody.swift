import CryptoKit
import Foundation
import Synchronization
import XinuStore

/// What a request carries. A file stays on the disk until the way takes its next piece, so its size costs no memory.
public enum WireBody: Sendable, Equatable {
  case data(Data)
  case file(URL, size: Int)

  init(_ file: Store.OwnFile) throws {
    switch file {
    case .disk(let url):
      self = .file(url, size: try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
    case .slice(let url, let range): self = .data(try UploadCarrier.bytes(url, range))
    case .memory(let data): self = .data(data)
    }
  }

  public var count: Int {
    switch self {
    case .data(let data): data.count
    case .file(_, let size): size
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
    case .file(let url, let size):
      let file = try FileHandle(forReadingFrom: url)
      defer { try? file.close() }
      var left = size
      while left > 0 {
        // Its length was said before the first byte, so one that became shorter meanwhile cannot be sent.
        guard let piece = try file.read(upToCount: min(most, left)), !piece.isEmpty else {
          throw CocoaError(.fileReadCorruptFile)
        }
        left -= piece.count
        try await take(piece)
      }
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
    public func whole() throws -> Data {
      switch self {
      case .data(let data): data
      case .file(let url, _): try Data(contentsOf: url)
      }
    }
  }
#endif
