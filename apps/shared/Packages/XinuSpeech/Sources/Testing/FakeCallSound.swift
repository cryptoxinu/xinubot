#if DEBUG
  import Foundation
  import Synchronization
  import XinuSpeech

  /// A loudspeaker and a microphone that are not there. It notes what was played, and says what a test says.
  public final class FakeCallSound: CallSound {
    public enum State: Sendable, Equatable { case off, hears, speaks }
    private struct Inner {
      var state = State.off
      var played: [Data] = []
      var spoken: AsyncStream<Data>.Continuation?
      var fails = false
    }
    private let inner = Mutex(Inner())

    public init() {}

    public var state: State { inner.withLock { $0.state } }
    public var played: [Data] { inner.withLock { $0.played } }
    /// The microphone cannot be opened.
    public func failsToSpeak() { inner.withLock { $0.fails = true } }
    public func says(_ words: String) {
      _ = inner.withLock { $0.spoken }?.yield(Data(words.utf8))
    }

    public func listen() async throws {
      inner.withLock {
        $0.spoken?.finish()
        ($0.spoken, $0.state) = (nil, .hears)
      }
    }
    public func speak() async throws -> AsyncStream<Data> {
      let (stream, spoken) = AsyncStream<Data>.makeStream()
      try inner.withLock {
        if $0.fails { throw CancellationError() }
        $0.spoken?.finish()
        ($0.spoken, $0.state) = (spoken, .speaks)
      }
      return stream
    }
    public func play(_ piece: Data) async { inner.withLock { $0.played.append(piece) } }
    public func end() async {
      inner.withLock {
        $0.spoken?.finish()
        ($0.spoken, $0.state) = (nil, .off)
      }
    }
  }
#endif
