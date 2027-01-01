import Foundation

/// The way of the sound from the system, which gives it on a thread of its own and waits for nobody, into a meeting. At the
/// end everything that was heard still arrives.
public final class SoundFeed<Heard: Sendable>: Sendable {
  private let waiting: AsyncStream<(Heard, Date)>.Continuation
  private let work: Task<Void, Never>

  /// `samples`: one channel of what was heard, and its rate.
  public init(
    of who: HeardBy, into meeting: AsyncStream<SoundChunk>.Continuation,
    _ samples: @escaping @Sendable (Heard) -> (samples: [Float], rate: Double)
  ) {
    let (heard, waiting) = AsyncStream<(Heard, Date)>.makeStream()
    self.waiting = waiting
    work = Task {
      var slower = SlowerSound()
      for await (one, ended) in heard {
        let sound = samples(one)
        meeting.yield(
          SoundChunk(
            who: who, samples: slower.take(sound.samples, rate: sound.rate), ended: ended))
      }
    }
  }

  public func take(_ heard: Heard, ended: Date = Date()) { waiting.yield((heard, ended)) }

  /// Nothing more comes. What came before is still on its way.
  public func close() { waiting.finish() }

  /// Returns when all of it is in the meeting.
  public func end() async {
    close()
    await work.value
  }
}
