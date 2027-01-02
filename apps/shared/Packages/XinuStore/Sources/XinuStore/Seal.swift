import CryptoKit
import Foundation
import GRDB
import Synchronization

/// The key of a store, for as long as that is open. An iPhone needs none: there the system seals the files of the app.
///
/// Each text of the database is sealed by itself, before SQLite sees it. So none lies open in a page, in the journal or
/// in what SQLite keeps beside them. Ids, numbers, times, kinds and states are not sealed, since statements look for them.
final class Seal: Sendable {
  static let none = Seal(nil)

  let isOn: Bool
  private let key: Mutex<SymmetricKey?>

  init(_ key: SymmetricKey?) {
    isOn = key != nil
    self.key = Mutex(key)
  }

  /// Afterwards nothing can be sealed or opened with it.
  func forget() { key.withLock { $0 = nil } }

  /// `place` says where it belongs. It does not open anywhere else.
  func close(_ bytes: some DataProtocol, as place: Data = Data()) throws -> Data {
    guard let key = key.withLock({ $0 }) else { throw StoreError.closed }
    // Nil only for a nonce of another length than the usual one.
    guard let closed = try AES.GCM.seal(bytes, using: key, authenticating: place).combined else {
      throw StoreError.closed
    }
    return closed
  }

  func open(_ closed: Data, as place: Data = Data()) throws -> Data {
    guard let key = key.withLock({ $0 }) else { throw StoreError.closed }
    return try AES.GCM.open(AES.GCM.SealedBox(combined: closed), using: key, authenticating: place)
  }

  /// `sealed(text)` for all that is written, `opened(column)` for all that is read. Without a key both give back what
  /// they get. In a sealed store a text that lies open is an error, and is not shown.
  func add(to db: Database) {
    db.add(
      function: DatabaseFunction("sealed", argumentCount: 1) { [self] values in
        guard isOn else { return values[0] }
        guard let text = String.fromDatabaseValue(values[0]) else { return nil }
        return try close(Data(text.utf8))
      })
    db.add(
      function: DatabaseFunction("opened", argumentCount: 1, pure: true) { [self] values in
        guard isOn else { return values[0] }
        guard let closed = Data.fromDatabaseValue(values[0]) else { return nil }
        return String(decoding: try open(closed), as: UTF8.self)
      })
  }
}

/// How a sealed file lies on the disk: a random name of its own, and then its bytes in pieces that are sealed one by one,
/// so that a large file never lies in memory. Each piece is tied to the name, to its number and to whether it is the last
/// one. None can be moved, swapped or left out.
private enum Pieces {
  static let name = 16
  static let size = 64 * 1024
  /// The nonce and the tag.
  static let extra = 28

  static func place(_ name: Data, _ index: Int, isLast: Bool) -> Data {
    name + withUnsafeBytes(of: UInt64(index).bigEndian) { Data($0) } + Data([isLast ? 1 : 0])
  }
}

/// Takes a file to the disk piece by piece, and its digest with it.
public final class FileWriter: Sendable {
  public let url: URL
  private let seal: Seal
  private struct State {
    var file: FileHandle?
    let name: Data
    var hash = SHA256()
    var size = 0
    /// Not on the disk yet, since only the end of the file says which piece is the last one.
    var waiting = Data()
    var index = 0
  }
  private let state: Mutex<State>

  public convenience init(_ url: URL) throws { try self.init(url, .none) }

  init(_ url: URL, _ seal: Seal) throws {
    self.url = url
    self.seal = seal
    let name = seal.isOn ? Data((0..<Pieces.name).map { _ in UInt8.random(in: 0...255) }) : Data()
    try name.write(to: url)
    let file = try FileHandle(forWritingTo: url)
    try file.seekToEnd()
    state = Mutex(State(file: file, name: name))
  }

  /// Whether the bytes may lie open anywhere else on the disk.
  public var isSealed: Bool { seal.isOn }

  /// How many bytes it has taken.
  public var size: Int { state.withLock { $0.size } }

  public func write(_ bytes: Data) throws {
    try state.withLock { state in
      state.hash.update(data: bytes)
      state.size += bytes.count
      guard seal.isOn else {
        try state.file?.write(contentsOf: bytes)
        return
      }
      let all = state.waiting + bytes
      var start = all.startIndex
      while all.endIndex - start > Pieces.size {
        try put(all[start..<start + Pieces.size], isLast: false, &state)
        start += Pieces.size
      }
      state.waiting = Data(all[start...])
    }
  }

  /// The digest and the size of all that was written. Nothing can be written after it.
  @discardableResult
  public func finish() throws -> (sha: String, size: Int) {
    try state.withLock { state in
      if seal.isOn, state.file != nil { try put(state.waiting, isLast: true, &state) }
      state.waiting = Data()
      try state.file?.close()
      state.file = nil
      return (state.hash.finalize().map { String(format: "%02x", $0) }.joined(), state.size)
    }
  }

  private func put(_ piece: Data, isLast: Bool, _ state: inout State) throws {
    let place = Pieces.place(state.name, state.index, isLast: isLast)
    try state.file?.write(contentsOf: seal.close(piece, as: place))
    state.index += 1
  }

  deinit { state.withLock { try? $0.file?.close() } }
}

/// A file of the store on the disk.
public struct StoredFile: Sendable, Equatable {
  public let url: URL
  /// Of its bytes, however they lie there.
  public let size: Int
  private let seal: Seal

  /// Nil when nothing is there.
  init?(_ url: URL, _ seal: Seal) {
    guard let onDisk = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize else {
      return nil
    }
    self.url = url
    self.seal = seal
    size = seal.isOn ? SealedReader.size(of: onDisk) : onDisk
  }

  public static func == (one: StoredFile, other: StoredFile) -> Bool {
    one.url == other.url && one.size == other.size
  }

  public var isSealed: Bool { seal.isOn }

  /// All of it. One that is not sealed is read in only where somebody looks at it, however large it is.
  public func bytes() throws -> Data { try Self.bytes(of: url, seal) }

  /// Some of them. Of a sealed file only the pieces that hold them are opened.
  public func bytes(_ range: Range<Int>) throws -> Data {
    guard range.upperBound <= size else { throw CocoaError(.fileReadCorruptFile) }
    guard seal.isOn else { return Data(try bytes()[range]) }
    var reader = try SealedReader(url, seal)
    guard reader.size == size else { throw CocoaError(.fileReadCorruptFile) }
    let first = range.lowerBound / Pieces.size
    let before = range.lowerBound - first * Pieces.size
    try reader.skip(to: first)
    var all = Data(capacity: range.count + 2 * Pieces.size)
    while all.count < before + range.count, let piece = try reader.next() { all.append(piece) }
    return Data(all.dropFirst(before).prefix(range.count))
  }

  static func bytes(of url: URL, _ seal: Seal) throws -> Data {
    guard seal.isOn else { return try Data(contentsOf: url, options: .mappedIfSafe) }
    var reader = try SealedReader(url, seal)
    var all = Data(capacity: reader.size)
    while let piece = try reader.next() { all.append(piece) }
    return all
  }

  /// The bytes of a sealed file in their order, at most so many at a time.
  public func pieces(of most: Int, _ take: (Data) async throws -> Void) async throws {
    var reader = try SealedReader(url, seal)
    guard reader.size == size else { throw CocoaError(.fileReadCorruptFile) }
    while let piece = try reader.next() {
      var rest = piece[...]
      while !rest.isEmpty {
        try await take(Data(rest.prefix(most)))
        rest = rest.dropFirst(most)
      }
    }
  }
}

private struct SealedReader {
  let size: Int
  private let file: FileHandle
  private let seal: Seal
  private let name: Data
  private let count: Int
  private var index = 0

  init(_ url: URL, _ seal: Seal) throws {
    file = try FileHandle(forReadingFrom: url)
    self.seal = seal
    let onDisk = Int(try file.seekToEnd())
    try file.seek(toOffset: 0)
    name = try file.read(upToCount: Pieces.name) ?? Data()
    count = Self.count(of: onDisk)
    size = Self.size(of: onDisk)
    // Even an empty file has one piece.
    guard name.count == Pieces.name, count > 0 else { throw CocoaError(.fileReadCorruptFile) }
  }

  private static func count(of onDisk: Int) -> Int {
    let rest = onDisk - Pieces.name
    return rest > 0 ? (rest - 1) / (Pieces.size + Pieces.extra) + 1 : 0
  }

  static func size(of onDisk: Int) -> Int {
    max(0, onDisk - Pieces.name - count(of: onDisk) * Pieces.extra)
  }

  mutating func skip(to index: Int) throws {
    try file.seek(toOffset: UInt64(Pieces.name + index * (Pieces.size + Pieces.extra)))
    self.index = index
  }

  mutating func next() throws -> Data? {
    guard index < count else { return nil }
    let closed = try file.read(upToCount: Pieces.size + Pieces.extra) ?? Data()
    let place = Pieces.place(name, index, isLast: index == count - 1)
    index += 1
    return try seal.open(closed, as: place)
  }
}
