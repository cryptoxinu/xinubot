#if DEBUG
  import Foundation
  import Synchronization
  import XinuSpeech

  /// The sound of a made-up meeting. Every word is one number, held for as long as it is said.
  public final class FakeMeetingSource: MeetingSource {
    struct NoSound: Error {}
    private struct State {
      var starts: [Set<HeardBy>] = []
      var sound: AsyncStream<SoundChunk>.Continuation?
      var fails = false
      var misses: @Sendable (Set<HeardBy>) -> Void = { _ in }
    }
    private let state = Mutex(State())
    public init() {}

    public var isOn: Bool { state.withLock { $0.sound != nil } }
    /// What was asked for, each time that it began.
    public var starts: [Set<HeardBy>] { state.withLock { $0.starts } }
    public func fails(_ isOn: Bool) { state.withLock { $0.fails = isOn } }

    /// As when the system gives one of them no longer, or again.
    public func misses(_ sources: Set<HeardBy>) { state.withLock { $0.misses }(sources) }

    public func start(
      _ sources: Set<HeardBy>, misses: @escaping @Sendable (Set<HeardBy>) -> Void
    ) async throws -> AsyncStream<SoundChunk> {
      let (stream, sound) = AsyncStream<SoundChunk>.makeStream()
      try state.withLock {
        guard !$0.fails else { throw NoSound() }
        $0.starts.append(sources)
        $0.sound = sound
        $0.misses = misses
      }
      return stream
    }
    public func stop() async { breaksOff() }

    /// As when the headphones are pulled out.
    public func breaksOff() {
      let sound = state.withLock { state in
        defer { state.sound = nil }
        return state.sound
      }
      sound?.finish()
    }

    public func hears(
      _ word: Int16, for seconds: Double = 2, by who: HeardBy = .room, until ended: Date
    ) {
      let samples = [Int16](repeating: word, count: Int(seconds * Double(SoundPiece.rate)))
      _ = state.withLock { $0.sound }?.yield(
        SoundChunk(who: who, samples: samples, ended: ended))
    }
  }

  /// Knows a word for each number, and says it for every piece in which it is.
  public final class FakeMeetingWriter: MeetingWriter {
    struct NoModel: Error {}
    private struct State {
      var words: [Int16: String]
      var availability: SpeechAvailability
    }
    private let state: Mutex<State>

    public init(_ words: [Int16: String] = [:], _ availability: SpeechAvailability = .ready) {
      state = Mutex(State(words: words, availability: availability))
    }
    public func becomes(_ availability: SpeechAvailability) {
      state.withLock { $0.availability = availability }
    }

    public func availability(for locale: Locale) async -> SpeechAvailability {
      state.withLock { $0.availability }
    }
    public func makeReady(for locale: Locale) async throws {
      guard state.withLock({ $0.availability }) == .ready else { throw NoModel() }
    }
    public func write(
      _ sounds: AsyncStream<SoundPiece>, of who: HeardBy, in locale: Locale
    ) -> AsyncThrowingStream<HeardWords, any Error> {
      let words = state.withLock { $0.words }
      let (stream, told) = AsyncThrowingStream<HeardWords, any Error>.makeStream()
      let work = Task {
        for await piece in sounds {
          let number = piece.samples.first ?? 0
          told.yield(
            HeardWords(
              who: who, at: piece.at, until: piece.ends, text: words[number] ?? "word \(number)"))
        }
        told.finish()
      }
      told.onTermination = { _ in work.cancel() }
      return stream
    }
  }
#endif
