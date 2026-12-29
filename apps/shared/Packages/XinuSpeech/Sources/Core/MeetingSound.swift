import Foundation

/// Where something was heard: by the microphone, or as sound that the Mac itself played.
public enum HeardBy: String, Codable, Sendable, CaseIterable { case room, mac }

/// Sound as it comes in, with the time at which it ended. Every source gives one channel at `SoundPiece.rate`.
public struct SoundChunk: Sendable {
  public let who: HeardBy
  public let samples: [Int16]
  public let ended: Date

  public init(who: HeardBy, samples: [Int16], ended: Date) {
    (self.who, self.samples, self.ended) = (who, samples, ended)
  }
}

/// A short stretch of a meeting, as it waits to be written down. Times are milliseconds since the meeting began.
public struct SoundPiece: Sendable, Equatable {
  public static let rate = 16_000
  public let who: HeardBy
  public let at: Int
  public let samples: [Int16]

  public init(who: HeardBy, at: Int, samples: [Int16]) {
    (self.who, self.at, self.samples) = (who, at, samples)
  }

  public var ends: Int { at + samples.count * 1000 / Self.rate }

  /// What of it lies behind this time. Nil: nothing.
  func after(_ time: Int) -> SoundPiece? {
    guard time > at else { return self }
    guard time < ends else { return nil }
    let gone = (time - at) * Self.rate / 1000
    return SoundPiece(who: who, at: time, samples: Array(samples.dropFirst(gone)))
  }

  var bytes: Data { samples.withUnsafeBytes { Data($0) } }

  init(who: HeardBy, at: Int, bytes: Data) {
    var samples = [Int16](repeating: 0, count: bytes.count / MemoryLayout<Int16>.size)
    _ = samples.withUnsafeMutableBytes { bytes.copyBytes(to: $0) }
    self.init(who: who, at: at, samples: samples)
  }
}

/// Certain words, and from when to when they were said. Without text it says that nothing more comes from before `until`.
public struct HeardWords: Codable, Sendable, Equatable {
  public let who: HeardBy
  public let at: Int
  public let until: Int
  public let text: String

  public init(who: HeardBy, at: Int, until: Int, text: String) {
    (self.who, self.at, self.until, self.text) = (who, at, until, text)
  }
}

/// The microphone of a meeting, and the sound of the Mac where the owner wants it too.
public protocol MeetingSource: Sendable {
  /// It ends by itself only when the sound broke off. `misses`: which of them cannot be heard now, each time that this
  /// changes. It goes on trying for them, and only without a microphone it does not begin.
  func start(
    _ sources: Set<HeardBy>, misses: @escaping @Sendable (Set<HeardBy>) -> Void
  ) async throws -> AsyncStream<SoundChunk>
  /// Returns when all that was heard has come out of the stream's other end.
  func stop() async
}
extension MeetingSource {
  func start(_ sources: Set<HeardBy>) async throws -> AsyncStream<SoundChunk> {
    try await start(sources, misses: { _ in })
  }
}

/// Turns the sound of a meeting into text on this device.
public protocol MeetingWriter: Sendable {
  /// Never `.microphoneDenied`: this one needs no microphone.
  func availability(for locale: Locale) async -> SpeechAvailability
  /// Returns when the model is on this device.
  func makeReady(for locale: Locale) async throws
  /// Takes the pieces at its own pace, and ends after the last word of the last one.
  func write(_ sounds: AsyncStream<SoundPiece>, of who: HeardBy, in locale: Locale)
    -> AsyncThrowingStream<HeardWords, any Error>
}

/// Makes pieces of even length of what comes in. Where the sound had a gap, a new piece begins.
struct SoundPacker {
  /// So much of a meeting can be lost when the Mac goes off without a word.
  static let length = 2_000
  /// The clock of the sound and that of the Mac differ by a little.
  private static let slack = 1_000

  let who: HeardBy
  let began: Date
  private var at: Int?
  private var samples: [Int16] = []

  init(who: HeardBy, began: Date) { (self.who, self.began) = (who, began) }

  mutating func take(_ chunk: SoundChunk) -> [SoundPiece] {
    let length = chunk.samples.count * 1000 / SoundPiece.rate
    let start = max(0, Int(chunk.ended.timeIntervalSince(began) * 1000) - length)
    var full: [SoundPiece] = []
    if let at, abs(at + samples.count * 1000 / SoundPiece.rate - start) > Self.slack {
      full += rest()
      // Never back into what is there already.
      self.at = max(start, full.last?.ends ?? 0)
    }
    if at == nil { at = start }
    samples += chunk.samples
    let most = Self.length * SoundPiece.rate / 1000
    while samples.count >= most, let at {
      full.append(SoundPiece(who: who, at: at, samples: Array(samples.prefix(most))))
      samples.removeFirst(most)
      self.at = at + Self.length
    }
    return full.filter(\.isHeard)
  }

  mutating func rest() -> [SoundPiece] {
    guard let at, !samples.isEmpty else { return [] }
    let last = SoundPiece(who: who, at: at, samples: samples)
    (self.at, samples) = (nil, [])
    return [last].filter(\.isHeard)
  }
}

extension SoundPiece {
  /// A Mac that plays nothing gives plain zeros, and a microphone never does.
  fileprivate var isHeard: Bool { samples.contains { $0 != 0 } }
}

/// Puts the words of both sources into one order, and leaves out what the microphone heard of the Mac's own loudspeaker:
/// the very same words at the very same time, and nothing else. Somebody who repeats a sentence with one other word may
/// say its opposite, so whatever is in doubt stands there twice.
struct HeardOrder {
  /// The other source may still have words from before.
  static let waits = 8_000
  /// The two are cut at pauses, which are not found at quite the same place.
  private static let slack = 1_500

  let isBoth: Bool

  /// Takes out of `waiting` what can stand in the transcript now. `now` and the times of the words are of one clock.
  func settled(_ waiting: inout [HeardWords], now: Int?) -> [HeardWords] {
    if isBoth {
      let all = waiting
      waiting.removeAll { isEcho($0, among: all) }
    }
    waiting.sort { ($0.at, $0.until) < ($1.at, $1.until) }
    guard isBoth, let now else {
      defer { waiting = [] }
      return waiting
    }
    let ready = waiting.prefix { $0.until + Self.waits <= now }
    waiting.removeFirst(ready.count)
    return Array(ready)
  }

  private func isEcho(_ words: HeardWords, among all: [HeardWords]) -> Bool {
    guard words.who == .room else { return false }
    let mine = Self.words(words.text)
    let played = all.filter { $0.who == .mac }.sorted { ($0.at, $0.until) < ($1.at, $1.until) }
    guard !mine.isEmpty else { return false }
    // It may be cut into more parts there than here.
    return played.indices.contains { first in
      guard abs(played[first].at - words.at) <= Self.slack else { return false }
      var said: [String] = []
      for part in played[first...] {
        said += Self.words(part.text)
        guard said.count < mine.count else {
          return said == mine && abs(part.until - words.until) <= Self.slack
        }
      }
      return false
    }
  }

  private static func words(_ text: String) -> [String] {
    text.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
  }
}
