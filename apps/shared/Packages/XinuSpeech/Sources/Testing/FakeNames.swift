#if DEBUG
  import Foundation
  import Synchronization
  import XinuSpeech

  /// Answers as a test wants it. Nil: nobody can say.
  public final class FakeCallReader: CallReader {
    private let state: Mutex<(answer: Bool?, asked: [String])>

    public init(_ answer: Bool? = true) { state = Mutex((answer, [])) }
    public func answers(_ answer: Bool?) { state.withLock { $0.answer = answer } }
    public var asked: [String] { state.withLock { $0.asked } }

    public func asks(_ words: String, of name: String) async -> Bool? {
      state.withLock {
        $0.asked.append("\(name): \(words)")
        return $0.answer
      }
    }
  }

  /// Knows a word for each number, as `FakeMeetingWriter` does. A number without a word is a voice that nobody understands,
  /// and nought is quiet.
  public final class FakeNameWriter: NameWriter {
    struct NoModel: Error {}
    private struct State {
      var words: [Int16: String]
      var availability: SpeechAvailability
      var writes = 0
      var isWriting = 0
      var heard = 0
      var names: [String] = []
      var better: (String, String)?
    }
    private let state: Mutex<State>

    public init(_ words: [Int16: String] = [:], _ availability: SpeechAvailability = .ready) {
      state = Mutex(State(words: words, availability: availability))
    }
    public func becomes(_ availability: SpeechAvailability) {
      state.withLock { $0.availability = availability }
    }
    /// How often it began to write. Until somebody speaks it does not.
    public var writes: Int { state.withLock { $0.writes } }
    public var isWriting: Bool { state.withLock { $0.isWriting > 0 } }
    /// So many pieces of sound came to it.
    public var heard: Int { state.withLock { $0.heard } }
    public var names: [String] { state.withLock { $0.names } }

    /// The first word becomes another one as soon as a second follows.
    public func corrects(_ word: String, to other: String) {
      state.withLock { $0.better = (word, other) }
    }

    public func availability(for locale: Locale) async -> SpeechAvailability {
      state.withLock { $0.availability }
    }
    public func makeReady(for locale: Locale) async throws {
      guard state.withLock({ $0.availability }) == .ready else { throw NoModel() }
    }
    public func write(
      _ sounds: AsyncStream<[Int16]>, knowing names: [String], in locale: Locale
    ) -> AsyncThrowingStream<TranscriptUpdate, any Error> {
      let words = state.withLock {
        ($0.writes, $0.isWriting, $0.names) = ($0.writes + 1, $0.isWriting + 1, names)
        return $0.words
      }
      let (stream, updates) = AsyncThrowingStream<TranscriptUpdate, any Error>.makeStream()
      let work = Task {
        var said: [String] = []
        for await samples in sounds {
          // The quiet from before the first word lies in front of it.
          let new = Set(samples.filter { $0 != 0 }).sorted().compactMap { words[$0] }
          said += new.filter { $0 != said.last }
          if said.count > 1, let better = state.withLock({ $0.better }), said[0] == better.0 {
            said[0] = better.1
          }
          updates.yield(TranscriptUpdate(stable: said.joined(separator: " "), tentative: ""))
          state.withLock { $0.heard += 1 }
        }
        updates.finish()
        state.withLock { $0.isWriting -= 1 }
      }
      updates.onTermination = { _ in work.cancel() }
      return stream
    }
  }
#endif
