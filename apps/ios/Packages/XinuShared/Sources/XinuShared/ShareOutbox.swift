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
///
/// It takes nothing that the Mac would refuse for its size later on (`MessageRequest` in the protocol), for the owner
/// would then have an envelope that can never be sent.
public final class ShareWriter: Sendable {
  /// As many things as the field of a talk takes files.
  public static let mostItems = 30
  /// Longer than this, a text goes along as a file.
  public static let longestText = 20_000
  /// All shared texts and addresses together. What is over it goes along as a file too.
  static let mostWords = 500_000
  /// Of the owner's own words. With `mostWords` and the names it stays below the size of one message.
  static let longestComment = 50_000
  /// The protocol has 255 for each. The app may give a picture another ending, which needs room.
  static let longestName = 240

  public let id: UUID
  private let box: ShareBox
  private let making: URL
  private let place: URL
  private let step: @Sendable () throws -> Void
  private struct State {
    var items: [SharedItem] = []
    var parts = 0
    var words = 0
  }
  private let state = Mutex(State())

  init(box: ShareBox, making: URL, place: URL, step: @escaping @Sendable () throws -> Void) {
    id = box.id
    (self.box, self.making, self.place, self.step) = (box, making, place, step)
  }

  public var items: [SharedItem] { state.withLock { $0.items } }

  public func add(_ link: URL) throws {
    // One with a whole picture in it is no address that a message could name.
    guard try keep(link.absoluteString, as: .link(link)) else { throw ShareError.tooLong }
  }

  public func add(_ text: String) throws {
    guard !text.isEmpty else { return }
    if try keep(text, as: .text(text)) { return }
    try add(name: "Shared text.txt", type: "text/plain", from: Pieces(Data(text.utf8)).next)
  }

  /// False when it is too long to stand in the message.
  private func keep(_ words: String, as item: SharedItem) throws -> Bool {
    let size = try Self.size(words)
    return try state.withLock {
      guard $0.items.count < Self.mostItems else { throw ShareError.tooMany }
      guard words.utf16.count <= Self.longestText, $0.words + size <= Self.mostWords else {
        return false
      }
      $0.words += size
      $0.items.append(item)
      return true
    }
  }

  /// In a message, where some letters take more room than in the text.
  private static func size(_ words: String) throws -> Int { try JSONEncoder().encode(words).count }

  /// `file` can be gone as soon as this returns.
  public func add(file: URL, name: String, type: String) throws {
    let about = try file.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
    guard about.isDirectory != true else { throw ShareError.nothing }
    // Before anything is written. What the bytes come to is counted again while they are read.
    guard about.fileSize ?? 0 <= ShareOutbox.largestFile else { throw ShareError.tooLarge }
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    try add(name: name, type: type) { try handle.read(upToCount: $0) }
  }

  /// `read` gives so many bytes at most, and fewer or none at the end. A single read may give less than there is.
  func add(name: String, type: String, from read: (Int) throws -> Data?) throws {
    let part = try state.withLock {
      guard $0.items.count < Self.mostItems else { throw ShareError.tooMany }
      $0.parts += 1
      return $0.parts
    }
    var size = 0
    do {
      try write("\(part)") { handle in
        try box.seal(
          part: part,
          from: {
            // A piece that is not full counts as the last one.
            var piece = Data()
            while piece.count < ShareBox.piece,
              let more = try read(ShareBox.piece - piece.count), !more.isEmpty
            { piece += more }
            size += piece.count
            guard size <= ShareOutbox.largestFile else { throw ShareError.tooLarge }
            return piece
          }, to: { try handle.write(contentsOf: $0) })
      }
      let item = SharedItem.file(name: Self.short(name), type: Self.short(type), path: "\(part)")
      try state.withLock {
        guard $0.items.count < Self.mostItems else { throw ShareError.tooMany }
        $0.items.append(item)
      }
    } catch {
      // No half of it stays, and the other things go on.
      try? FileManager.default.removeItem(at: making.appending(path: "\(part)"))
      throw error
    }
  }

  /// The ending stays, as it says what the file is.
  static func short(_ name: String) -> String {
    guard name.unicodeScalars.count > longestName else { return name }
    let ending = "." + (name as NSString).pathExtension
    let isEnding = ending.count > 1 && ending.unicodeScalars.count <= 20
    let room = longestName - (isEnding ? ending.unicodeScalars.count : 0)
    return String(String.UnicodeScalarView(name.unicodeScalars.prefix(room)))
      + (isEnding ? ending : "")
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
  /// whole envelope or none. After `tooLong` it can be called again with fewer words.
  public func finish(
    comment: String, bot: Slug? = nil, vault: Slug? = nil, at now: Date = Date()
  ) throws {
    let envelope = ShareEnvelope(
      id: id, comment: comment, items: items, bot: bot, vault: vault, createdAt: now)
    guard !envelope.items.isEmpty || !comment.isEmpty else { throw ShareError.nothing }
    guard comment.utf16.count <= Self.longestComment else { throw ShareError.tooLong }
    let words = Pieces(try JSONEncoder().encode(envelope))
    try write(ShareOutbox.letter) { handle in
      try handle.write(contentsOf: box.point)
      try box.seal(part: 0, from: { words.next(ShareBox.piece) ?? Data() }) {
        try handle.write(contentsOf: $0)
      }
    }
    try step()
    try FileManager.default.moveItem(at: making, to: place)
    // Another page may have been open beside this one, and both saw a free place at the start. Each looks after its own
    // step, so whichever came last sees them all.
    let outbox = ShareOutbox(folder: making.deletingLastPathComponent())
    guard outbox.waiting.count <= ShareOutbox.most else {
      try outbox.remove(id)
      throw ShareError.full
    }
  }

  /// The owner closed the sheet.
  public func discard() { try? FileManager.default.removeItem(at: making) }
}

/// Bytes that are in memory, one piece after the other.
private final class Pieces {
  private var rest: Data
  init(_ bytes: Data) { rest = bytes }

  func next(_ count: Int) -> Data? {
    defer { rest = rest.dropFirst(count) }
    return Data(rest.prefix(count))
  }
}
