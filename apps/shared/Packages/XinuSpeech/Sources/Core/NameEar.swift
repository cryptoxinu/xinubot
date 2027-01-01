import Foundation
import Synchronization

/// Writes down on this device what was just said, word by word.
public protocol NameWriter: Sendable {
  func availability(for locale: Locale) async -> SpeechAvailability
  /// Returns when the model is on this device.
  func makeReady(for locale: Locale) async throws
  /// Sound of one channel at `SoundPiece.rate`. The names help it to know them. It ends after the last word.
  func write(_ sounds: AsyncStream<[Int16]>, knowing names: [String], in locale: Locale)
    -> AsyncThrowingStream<TranscriptUpdate, any Error>
}

/// Listens until somebody calls a bot by its name. While nobody speaks it only looks at how loud it is, and of a talk
/// that does not begin with a name it writes down a few seconds and forgets them. Nothing of it leaves the memory.
public struct NameEar: Sendable {
  public enum Problem: Error { case brokeOff }

  /// So much from before the first loud moment belongs to it, for the first sound of a word is quiet.
  static let before = 1.0
  /// A name comes within this time, or not at all.
  static let longest = 5.0
  /// After so long without a voice nobody goes on.
  static let pause = 1.2
  /// The same after a name with words behind it, and after a name alone, which may be waiting for its words.
  static let pauseAfterWords = 0.9
  static let pauseAfterName = 2.0
  /// Whoever goes on for longer is heard on by the live talk.
  static let longestCall = 30.0

  private let source: any MeetingSource
  private let writer: any NameWriter

  public init(source: any MeetingSource, writer: any NameWriter) {
    (self.source, self.writer) = (source, writer)
  }

  /// Returns the first call, and the microphone is free again then. `heard` names the bot before that, and nobody when it
  /// was none after all.
  public func next(
    of names: [WakeName], in locale: Locale, heard: @escaping @Sendable (String?) -> Void = { _ in }
  ) async throws -> WakeCall {
    let sounds = try await source.start([.room])
    do {
      let call = try await listen(to: sounds, for: names, in: locale, heard: heard)
      await source.stop()
      return call
    } catch {
      await source.stop()
      throw error
    }
  }

  private func listen(
    to sounds: AsyncStream<SoundChunk>, for names: [WakeName], in locale: Locale,
    heard: @escaping @Sendable (String?) -> Void
  ) async throws -> WakeCall {
    var level = VoiceLevel()
    var kept: [Int16] = []
    var stretch: Stretch?
    /// Somebody speaks who called nobody. It is quiet again before the next look.
    var isOver = false
    defer { stretch?.drop() }
    for await chunk in sounds {
      try Task.checkCancellation()
      let isVoice = level.wasOn(chunk.samples)
      let time = Double(chunk.samples.count) / Double(SoundPiece.rate)
      if let now = stretch {
        now.take(chunk.samples, time, isVoice: isVoice)
        switch now.look() {
        case .goesOn: continue
        case .isNothing:
          now.drop()
          (stretch, isOver) = (nil, isVoice)
          if now.wasHeard { heard(nil) }
        case .isOver:
          stretch = nil
          if let call = await now.end() { return call }
          if now.wasHeard { heard(nil) }
        }
        kept = []
        continue
      }
      if isOver {
        isOver = isVoice
        continue
      }
      kept = Array((kept + chunk.samples).suffix(max(Self.kept, chunk.samples.count)))
      guard isVoice else { continue }
      stretch = Stretch(writer, names, locale, heard)
      stretch?.take(kept, time, isVoice: true)
      kept = []
    }
    try Task.checkCancellation()
    throw Problem.brokeOff
  }
  private static let kept = Int(before * Double(SoundPiece.rate))
}

/// From the first loud moment to the next pause.
private final class Stretch: Sendable {
  enum Look { case goesOn, isNothing, isOver }

  private final class Note: Sendable {
    struct State {
      var length = 0.0
      var quiet = 0.0
      var call: WakeCall?
      var isHeard = false
      var isWritten = false
    }
    let state = Mutex(State())

    /// The bot whose name is there for the first time.
    func take(_ call: WakeCall?) -> String? {
      state.withLock {
        $0.call = call
        guard let call, !$0.isHeard else { return nil }
        $0.isHeard = true
        return call.bot
      }
    }
  }

  private let note = Note()
  private let sound: AsyncStream<[Int16]>.Continuation
  private let reading: Task<Void, Never>

  init(
    _ writer: any NameWriter, _ names: [WakeName], _ locale: Locale,
    _ heard: @escaping @Sendable (String?) -> Void
  ) {
    let (sounds, sound) = AsyncStream<[Int16]>.makeStream()
    self.sound = sound
    let updates = writer.write(sounds, knowing: names.map(\.name), in: locale)
    reading = Task { [note] in
      // A model that gave up said nothing more, and the next voice is a new try.
      do {
        for try await update in updates {
          let call = WakeCall.find(names, in: update.stable + update.tentative)
          if let bot = note.take(call) { heard(bot) }
        }
      } catch {}
      note.state.withLock { $0.isWritten = true }
    }
  }

  func take(_ samples: [Int16], _ time: Double, isVoice: Bool) {
    sound.yield(samples)
    note.state.withLock {
      $0.length += time
      $0.quiet = isVoice ? 0 : $0.quiet + time
    }
  }

  var wasHeard: Bool { note.state.withLock { $0.isHeard } }

  func look() -> Look {
    note.state.withLock { state in
      guard let call = state.call else {
        if state.isWritten || state.length > NameEar.longest { return .isNothing }
        return state.quiet >= NameEar.pause ? .isOver : .goesOn
      }
      let pause = call.words.isEmpty ? NameEar.pauseAfterName : NameEar.pauseAfterWords
      let isOver =
        state.isWritten || state.quiet >= pause || state.length > NameEar.longestCall
      return isOver ? .isOver : .goesOn
    }
  }

  /// The last words become certain.
  func end() async -> WakeCall? {
    sound.finish()
    await withTaskCancellationHandler {
      await reading.value
    } onCancel: {
      drop()
    }
    return note.state.withLock { $0.call }
  }

  func drop() {
    sound.finish()
    reading.cancel()
  }
}
