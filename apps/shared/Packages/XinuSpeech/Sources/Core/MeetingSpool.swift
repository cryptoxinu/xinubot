import Foundation
import Synchronization

/// One line of a transcript.
public struct HeardLine: Codable, Sendable, Equatable {
  public let n: Int
  public let at: Int
  public let who: HeardBy
  public let text: String

  public init(n: Int, at: Int, who: HeardBy, text: String) {
    (self.n, self.at, self.who, self.text) = (n, at, who, text)
  }
}

/// A meeting that this Mac has taken and that is not all with the daemon yet, or whose sound the owner keeps.
public struct TakenMeeting: Codable, Sendable, Equatable, Identifiable {
  /// This Mac's own, and the name of the operation with which the daemon hears of it.
  public let id: UUID
  public let startedAt: Date
  public let title: String
  /// The talk that the notes belong to. Nil: a new one.
  public var threadId: String?
  public let sources: Set<HeardBy>
  public let keepsSound: Bool
  /// In which the meeting is held, as the system names it.
  public let language: String
  /// What the owner wants of the notes, said before the meeting. It goes into the talk as a message of theirs.
  public var wish: String?
  /// The daemon's own name of it, once it knows it.
  public var remote: String?
  /// The owner has ended it, or nobody spoke any more.
  public var endedAt: Date?
  /// Every word is in `lines` or with the daemon.
  public var isWritten = false
  /// The daemon has all of it. It is still here only for its sound.
  public var isSent = false
  /// Until when there is sound.
  public var heardUntil = 0
  /// When somebody last said something.
  public var lastWords = 0
  /// So far each source is written down.
  var through: [String: Int] = [:]
  var next = 1
  /// Certain, and not in the transcript yet: the other source may still say something from before.
  var waiting: [HeardWords] = []
  /// What the daemon has not got yet.
  public private(set) var lines: [HeardLine] = []

  public init(
    id: UUID = UUID(), startedAt: Date, title: String = "", threadId: String? = nil,
    sources: Set<HeardBy> = [.room], keepsSound: Bool = false,
    language: String = Locale.current.identifier, wish: String? = nil
  ) {
    self.id = id
    self.startedAt = startedAt
    self.title = title
    self.threadId = threadId
    self.sources = sources
    self.keepsSound = keepsSound
    self.language = language
    self.wish = wish
  }

  /// So many lines were heard.
  public var count: Int { next - 1 }
  var locale: Locale { Locale(identifier: language) }

  /// What the daemon takes in one line.
  private static let longest = 4_000

  mutating func add(_ words: [HeardWords]) {
    for one in words {
      for text in one.text.parts(of: Self.longest) {
        lines.append(HeardLine(n: next, at: one.at, who: one.who, text: text))
        next += 1
      }
    }
  }

  public mutating func sent(through n: Int) { lines.removeAll { $0.n <= n } }
}

extension String {
  /// Cut at spaces where that is possible, and counted as the daemon counts.
  fileprivate func parts(of most: Int) -> [String] {
    guard utf16.count > most else { return isEmpty ? [] : [self] }
    var (parts, part) = ([String](), "")
    for word in split(separator: " ") {
      if !part.isEmpty, part.utf16.count + word.utf16.count >= most {
        parts.append(part)
        part = ""
      }
      part += (part.isEmpty ? "" : " ") + word.prefix(most / 4)
    }
    return parts + [part]
  }
}

/// Closes what lies on the disk, so that nobody but this app reads it.
public protocol SoundSeal: Sendable {
  func seal(_ data: Data) throws -> Data
  func open(_ data: Data) throws -> Data
}

/// What was heard and is not written down yet, and the lines that the daemon has not got. A piece goes as soon as its words
/// are certain, unless the owner keeps the sound. All of it is sealed, and on this Mac only.
public final class MeetingSpool: Sendable {
  enum Problem: Error { case noPlace }

  private static let record = "meeting"
  private let place: any SpoolPlace
  /// What the disk did not take: it was full, or gone for a moment. It counts before what lies there.
  private let unkept = MemoryPlace()
  /// What was removed must not come back out of there.
  private let turn = Mutex(())

  /// Without a folder it is kept in memory, and is gone with the app.
  public init(folder: URL?, seal: any SoundSeal) {
    place = folder.map { SealedFolder(root: $0, seal: seal) } ?? MemoryPlace()
  }

  public func all() -> [TakenMeeting] {
    Set(place.meetings() + unkept.meetings()).compactMap { id in
      guard let data = read(Self.record, of: id) else {
        // Nothing can open it any more, or it broke off before it had begun.
        if place.isUnreadable(Self.record, of: id) { remove(id) }
        return nil
      }
      return try? JSONDecoder().decode(TakenMeeting.self, from: data)
    }.sorted { $0.startedAt < $1.startedAt }
  }

  /// Reserve the end marker before the microphone opens. Renaming it needs no new recording or seal.
  func reserveEnd(_ id: UUID) throws {
    try place.write(Data([1]), as: "reserve", of: id)
  }

  func markEnd(_ id: UUID) { place.markEnd(id) }

  func hasEnded(_ id: UUID) -> Bool { place.names(of: id).contains("ended") }

  /// Whether it lies on the disk. If not, it is held here until `again` has brought it there.
  @discardableResult
  func save(_ meeting: TakenMeeting) -> Bool {
    guard let data = try? JSONEncoder().encode(meeting) else { return false }
    return write(data, as: Self.record, of: meeting.id)
  }
  @discardableResult
  func keep(_ piece: SoundPiece, of id: UUID) -> Bool {
    write(piece.bytes, as: Self.name(piece.who, piece.at), of: id)
  }

  /// Tries once more for all that the disk did not take. True: nothing is left.
  func again() -> Bool {
    for id in unkept.meetings() {
      for name in unkept.names(of: id) {
        turn.withLock { _ in
          guard let data = try? unkept.read(name, of: id) else { return }
          _ = write(data, as: name, of: id)
        }
      }
    }
    return unkept.meetings().allSatisfy { unkept.names(of: $0).isEmpty }
  }

  private func write(_ data: Data, as name: String, of id: UUID) -> Bool {
    do { try place.write(data, as: name, of: id) } catch {
      unkept.write(data, as: name, of: id)
      return false
    }
    unkept.remove(name, of: id)
    return true
  }
  private func read(_ name: String, of id: UUID) -> Data? {
    (try? unkept.read(name, of: id)) ?? (try? place.read(name, of: id))
  }

  /// When each piece begins, in order.
  func pieces(of who: HeardBy, in id: UUID) -> [Int] {
    Set(place.names(of: id) + unkept.names(of: id)).compactMap { name in
      let parts = name.split(separator: "-")
      return parts.count == 2 && parts[0] == who.rawValue ? Int(parts[1]) : nil
    }.sorted()
  }

  func piece(at: Int, of who: HeardBy, in id: UUID) -> SoundPiece? {
    read(Self.name(who, at), of: id).map { SoundPiece(who: who, at: at, bytes: $0) }
  }

  /// The words of all before this time are in the record. No piece is longer than a full one, and a shorter one may stay a
  /// little longer than it has to. As long as the disk has not taken that record, the sound that lies there stays: after a
  /// crash it is all that is left of those words.
  func drop(_ who: HeardBy, before time: Int, of id: UUID) {
    let isSaved = !unkept.names(of: id).contains(Self.record)
    for at in pieces(of: who, in: id) where at + SoundPacker.length <= time {
      unkept.remove(Self.name(who, at), of: id)
      if isSaved { place.remove(Self.name(who, at), of: id) }
    }
  }

  /// Whether nothing of it is left.
  @discardableResult
  public func remove(_ id: UUID) -> Bool {
    turn.withLock { _ in
      unkept.remove(id)
      return place.remove(id)
    }
  }

  /// Of a meeting whose sound was kept: one file that every player knows, both sources in one. It is made piece by piece.
  public func sound(of meeting: TakenMeeting, into write: (Data) throws -> Void) throws {
    let all = HeardBy.allCases.map { who in (who, pieces(of: who, in: meeting.id)) }
    let ends =
      all.compactMap { who, times in
        times.last.flatMap { piece(at: $0, of: who, in: meeting.id)?.ends }
      }.max() ?? 0
    try write(WaveHead.data(samples: ends * SoundPiece.rate / 1000))
    var open: [HeardBy: SoundPiece] = [:]
    var left = Dictionary(uniqueKeysWithValues: all.map { ($0.0, $0.1[...]) })
    // Ten seconds at a time.
    for start in stride(from: 0, to: ends, by: 10_000) {
      let count = (min(start + 10_000, ends) - start) * SoundPiece.rate / 1000
      var mix = [Int32](repeating: 0, count: count)
      for who in HeardBy.allCases {
        while true {
          if open[who] == nil, let at = left[who]?.first, at < start + 10_000 {
            left[who]?.removeFirst()
            open[who] = piece(at: at, of: who, in: meeting.id)
            if open[who] == nil { continue }
          }
          guard let piece = open[who], piece.at < start + 10_000 else { break }
          let from = (piece.at - start) * SoundPiece.rate / 1000
          for (index, sample) in piece.samples.enumerated() where mix.indices ~= from + index {
            mix[from + index] += Int32(sample)
          }
          // The rest of it belongs to the next ten seconds.
          guard piece.ends <= start + 10_000 else { break }
          open[who] = nil
        }
      }
      let samples = mix.map { Int16(clamping: $0).littleEndian }
      try write(samples.withUnsafeBytes { Data($0) })
    }
  }

  private static func name(_ who: HeardBy, _ at: Int) -> String { "\(who.rawValue)-\(at)" }
}

/// The beginning of a sound file without any compression.
enum WaveHead {
  static func data(samples: Int) -> Data {
    let (rate, bytes) = (UInt32(SoundPiece.rate), UInt32(clamping: samples * 2))
    var head = Data("RIFF".utf8)
    func add(_ value: UInt32) {
      withUnsafeBytes(of: value.littleEndian) { head.append(contentsOf: $0) }
    }
    func add(_ value: UInt16) {
      withUnsafeBytes(of: value.littleEndian) { head.append(contentsOf: $0) }
    }
    add(bytes &+ 36)
    head.append(Data("WAVEfmt ".utf8))
    add(UInt32(16))
    // Plain numbers, one channel.
    add(UInt16(1))
    add(UInt16(1))
    add(rate)
    add(rate * 2)
    add(UInt16(2))
    add(UInt16(16))
    head.append(Data("data".utf8))
    add(bytes)
    return head
  }
}

// MARK: Where it lies

private protocol SpoolPlace: Sendable {
  func meetings() -> [UUID]
  func names(of id: UUID) -> [String]
  func read(_ name: String, of id: UUID) throws -> Data
  func write(_ data: Data, as name: String, of id: UUID) throws
  func markEnd(_ id: UUID)
  func isUnreadable(_ name: String, of id: UUID) -> Bool
  func remove(_ name: String, of id: UUID)
  /// Whether nothing of it is there any more.
  func remove(_ id: UUID) -> Bool
}

private struct SealedFolder: SpoolPlace {
  let root: URL
  let seal: any SoundSeal

  private func folder(_ id: UUID) -> URL {
    root.appending(path: id.uuidString.lowercased(), directoryHint: .isDirectory)
  }
  private func listed(_ url: URL) -> [String] {
    (try? FileManager.default.contentsOfDirectory(atPath: url.path(percentEncoded: false))) ?? []
  }

  func meetings() -> [UUID] { listed(root).compactMap(UUID.init(uuidString:)) }
  func names(of id: UUID) -> [String] { listed(folder(id)) }
  func read(_ name: String, of id: UUID) throws -> Data {
    try seal.open(Data(contentsOf: folder(id).appending(path: name)))
  }
  func write(_ data: Data, as name: String, of id: UUID) throws {
    let sealed = try seal.seal(data)
    let url = folder(id).appending(path: name)
    do { try sealed.write(to: url, options: .atomic) } catch {
      try FileManager.default.createDirectory(at: folder(id), withIntermediateDirectories: true)
      // It holds what the owner said, and is of no use on another Mac.
      var (values, place) = (URLResourceValues(), root)
      values.isExcludedFromBackup = true
      try? place.setResourceValues(values)
      try sealed.write(to: url, options: .atomic)
    }
  }
  func markEnd(_ id: UUID) {
    let folder = folder(id)
    // If even a rename fails, recovery still requires a tap before listening.
    try? FileManager.default.moveItem(
      at: folder.appending(path: "reserve"), to: folder.appending(path: "ended"))
  }
  /// It is there, and no key of this app opens it. A disk that does not answer now is no reason to throw it away.
  func isUnreadable(_ name: String, of id: UUID) -> Bool {
    let url = folder(id).appending(path: name)
    guard let data = try? Data(contentsOf: url) else {
      return !FileManager.default.fileExists(atPath: url.path(percentEncoded: false))
    }
    return (try? seal.open(data)) == nil
  }
  func remove(_ name: String, of id: UUID) {
    try? FileManager.default.removeItem(at: folder(id).appending(path: name))
  }
  func remove(_ id: UUID) -> Bool {
    let folder = folder(id)
    try? FileManager.default.removeItem(at: folder)
    return !FileManager.default.fileExists(atPath: folder.path(percentEncoded: false))
  }
}

private final class MemoryPlace: SpoolPlace {
  private let all = Mutex<[UUID: [String: Data]]>([:])

  func meetings() -> [UUID] { all.withLock { Array($0.keys) } }
  func names(of id: UUID) -> [String] { all.withLock { Array(($0[id] ?? [:]).keys) } }
  func read(_ name: String, of id: UUID) throws -> Data {
    guard let data = all.withLock({ $0[id]?[name] }) else { throw MeetingSpool.Problem.noPlace }
    return data
  }
  func write(_ data: Data, as name: String, of id: UUID) {
    all.withLock { $0[id, default: [:]][name] = data }
  }
  func markEnd(_ id: UUID) {
    all.withLock { $0[id]?["ended"] = Data([1]) }
  }
  func isUnreadable(_ name: String, of id: UUID) -> Bool { false }
  func remove(_ name: String, of id: UUID) {
    all.withLock { _ = $0[id]?.removeValue(forKey: name) }
  }
  @discardableResult
  func remove(_ id: UUID) -> Bool {
    all.withLock { $0[id] = nil }
    return true
  }
}
