import Foundation
import Synchronization
import XinuPlatform
import XinuProtocol

/// The envelopes that wait, one folder for each. Nothing in them can be read without the key of the app.
public struct ShareOutbox: Sendable {
  public static let most = 20
  /// The same as a message in the app takes.
  public static let largestFile = 50 * 1024 * 1024
  /// One that is not finished has a name that no list shows.
  static let unfinished = ".making-"
  static let letter = "envelope"

  public let folder: URL
  /// Before each step on the disk. A test ends the extension there.
  let step: @Sendable () throws -> Void

  public init(folder: URL) { self.init(folder: folder) {} }

  init(folder: URL, step: @escaping @Sendable () throws -> Void) {
    self.folder = folder
    self.step = step
  }

  private var names: [String] {
    (try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false)))
      ?? []
  }

  /// Those that are whole, in no order.
  public var waiting: [UUID] { names.compactMap(UUID.init(uuidString:)) }

  private func place(_ id: UUID) -> URL {
    folder.appending(path: id.uuidString, directoryHint: .isDirectory)
  }

  /// Begins one. It counts from `finish` on.
  public func begin(
    to recipient: String, on device: DeviceId, id: UUID = UUID()
  ) throws -> ShareWriter {
    guard waiting.count < Self.most else { throw ShareError.full }
    let box = try ShareBox(sealing: id, to: recipient, on: device)
    try step()
    // It can be written while the phone gets locked, and read only while it is open.
    let protection: [FileAttributeKey: Any] = [
      .protectionKey: FileProtectionType.completeUnlessOpen
    ]
    let making = folder.appending(
      path: Self.unfinished + id.uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(
      at: making, withIntermediateDirectories: true, attributes: protection)
    try folder.keptFromBackup()
    return ShareWriter(box: box, making: making, place: place(id), step: step)
  }

  /// What an extension left that was ended. One that is younger may still be at work.
  public func dropUnfinished(before date: Date) {
    for name in names where name.hasPrefix(Self.unfinished) {
      let url = folder.appending(path: name)
      let made = try? url.resourceValues(forKeys: [.contentModificationDateKey])
      if made?.contentModificationDate ?? .distantPast < date {
        try? FileManager.default.removeItem(at: url)
      }
    }
  }

  private func box(_ id: UUID, _ key: any PushKey, _ device: DeviceId) throws -> (ShareBox, Data) {
    let letter = try Data(contentsOf: place(id).appending(path: Self.letter))
    guard letter.count > Self.point else { throw ShareError.unreadable }
    let box = try ShareBox(
      opening: id, point: Data(letter.prefix(Self.point)), with: key, on: device)
    return (box, Data(letter.dropFirst(Self.point)))
  }
  /// The length of a public half, uncompressed.
  private static let point = 65

  /// Throws `unreadable` for one that no try will open. Any other error can pass, as while the phone is locked.
  public func open(_ id: UUID, with key: any PushKey, on device: DeviceId) throws -> ShareEnvelope {
    let (box, sealed): (ShareBox, Data)
    do { (box, sealed) = try self.box(id, key, device) } catch let error as CocoaError {
      throw error
    } catch { throw ShareError.unreadable }
    guard let words = try? box.open(part: 0, sealed),
      let envelope = try? JSONDecoder().decode(ShareEnvelope.self, from: words), envelope.id == id
    else { throw ShareError.unreadable }
    return envelope
  }

  /// The bytes of a file in it.
  public func file(
    _ path: String, of id: UUID, with key: any PushKey, on device: DeviceId
  ) throws -> Data {
    guard let part = Int(path), part > 0 else { throw ShareError.unreadable }
    let (box, _) = try box(id, key, device)
    let sealed = try Data(contentsOf: place(id).appending(path: "\(part)"))
    do { return try box.open(part: part, sealed) } catch { throw ShareError.unreadable }
  }

  /// Everything that waits, and what is not finished.
  public func clear() throws {
    guard FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
    try FileManager.default.removeItem(at: folder)
  }

  public func remove(_ id: UUID) throws {
    let place = place(id)
    guard FileManager.default.fileExists(atPath: place.path(percentEncoded: false)) else { return }
    try FileManager.default.removeItem(at: place)
  }
}

/// Seals the things of one envelope as they come. The system lends a file only for a moment and on a thread of its own,
/// so its bytes are sealed there and then, and no copy of them is ever on the disk.
public final class ShareWriter: Sendable {
  /// Longer than this, a text goes along as a file.
  public static let longestText = 20_000

  public let id: UUID
  private let box: ShareBox
  private let making: URL
  private let place: URL
  private let step: @Sendable () throws -> Void
  private let state = Mutex<(items: [SharedItem], parts: Int)>(([], 0))

  init(box: ShareBox, making: URL, place: URL, step: @escaping @Sendable () throws -> Void) {
    id = box.id
    (self.box, self.making, self.place, self.step) = (box, making, place, step)
  }

  public var items: [SharedItem] { state.withLock { $0.items } }

  public func add(_ link: URL) { state.withLock { $0.items.append(.link(link)) } }

  public func add(_ text: String) throws {
    guard text.count > Self.longestText else {
      if !text.isEmpty { state.withLock { $0.items.append(.text(text)) } }
      return
    }
    let bytes = Data(text.utf8)
    guard bytes.count <= ShareOutbox.largestFile else { throw ShareError.tooLarge }
    try add(name: "Shared text.txt", type: "text/plain", from: Pieces(bytes).next)
  }

  /// `file` can be gone as soon as this returns.
  public func add(file: URL, name: String, type: String) throws {
    let about = try file.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
    guard about.isDirectory != true else { throw ShareError.nothing }
    guard about.fileSize ?? 0 <= ShareOutbox.largestFile else { throw ShareError.tooLarge }
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    try add(name: name, type: type) {
      // A piece that is not full counts as the last one, and a single read may give less than there is.
      var piece = Data()
      while piece.count < ShareBox.piece,
        let more = try handle.read(upToCount: ShareBox.piece - piece.count), !more.isEmpty
      { piece += more }
      return piece
    }
  }

  private func add(name: String, type: String, from next: () throws -> Data) throws {
    let part = state.withLock {
      $0.parts += 1
      return $0.parts
    }
    try write("\(part)") { handle in
      try box.seal(part: part, from: next) { try handle.write(contentsOf: $0) }
    }
    state.withLock { $0.items.append(.file(name: name, type: type, path: "\(part)")) }
  }

  private func write(_ name: String, _ work: (FileHandle) throws -> Void) throws {
    try step()
    let url = making.appending(path: name)
    guard
      FileManager.default.createFile(
        atPath: url.path(percentEncoded: false), contents: nil,
        attributes: [.protectionKey: FileProtectionType.completeUnlessOpen])
    else { throw CocoaError(.fileWriteUnknown) }
    let handle = try FileHandle(forWritingTo: url)
    defer { try? handle.close() }
    try work(handle)
    try handle.synchronize()
  }

  /// The letter comes last and the name of the folder after it, in one step. Whenever the extension is ended, there is a
  /// whole envelope or none.
  public func finish(
    comment: String, bot: Slug? = nil, vault: Slug? = nil, at now: Date = Date()
  ) throws {
    let envelope = ShareEnvelope(
      id: id, comment: comment, items: items, bot: bot, vault: vault, createdAt: now)
    guard !envelope.items.isEmpty || !comment.isEmpty else { throw ShareError.nothing }
    let words = Pieces(try JSONEncoder().encode(envelope))
    try write(ShareOutbox.letter) { handle in
      try handle.write(contentsOf: box.point)
      try box.seal(part: 0, from: words.next) { try handle.write(contentsOf: $0) }
    }
    try step()
    try FileManager.default.moveItem(at: making, to: place)
  }

  /// The owner closed the sheet.
  public func discard() { try? FileManager.default.removeItem(at: making) }
}

/// Bytes that are in memory, one piece after the other.
private final class Pieces {
  private var rest: Data
  init(_ bytes: Data) { rest = bytes }

  func next() -> Data {
    defer { rest = rest.dropFirst(ShareBox.piece) }
    return Data(rest.prefix(ShareBox.piece))
  }
}
