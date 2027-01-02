import AVFAudio
import CoreMedia
import Foundation
import Speech
import XinuSpeech

/// The analyser of the system writes down the few seconds in which a name may be. It says each word as soon as it guesses
/// it, and it works with less haste than the one that hears a turn.
public struct SystemNameWriter: NameWriter {
  enum Problem: Error { case noModel, noFormat }

  public init() {}

  public func availability(for locale: Locale) async -> SpeechAvailability {
    await SystemSpeechInput().availability(for: locale)
  }

  public func makeReady(for locale: Locale) async throws {
    for try await _ in SystemSpeechInput().installAssets(for: locale) {}
  }

  public func write(
    _ sounds: AsyncStream<[Int16]>, knowing names: [String], in locale: Locale
  ) -> AsyncThrowingStream<TranscriptUpdate, any Error> {
    let (stream, updates) = AsyncThrowingStream<TranscriptUpdate, any Error>.makeStream()
    let work = Task {
      do {
        try await Self.transcribe(sounds, knowing: names, in: locale, into: updates)
        updates.finish()
      } catch { updates.finish(throwing: error) }
    }
    updates.onTermination = { _ in work.cancel() }
    return stream
  }

  /// A call interrupted the live analyser before it had any text. Read only the saved sound.
  func recover(_ tail: [Int16], in locale: Locale) async -> String? {
    let samples = AsyncStream<[Int16]> { input in
      input.yield(tail)
      input.finish()
    }
    var words: String?
    do {
      for try await update in write(samples, knowing: [], in: locale) {
        words = update.stable + update.tentative
      }
    } catch {
      // A partial result still belongs in the field for the owner to read.
      return words
    }
    return words
  }

  private static func transcribe(
    _ sounds: AsyncStream<[Int16]>, knowing names: [String], in locale: Locale,
    into updates: AsyncThrowingStream<TranscriptUpdate, any Error>.Continuation
  ) async throws {
    guard let listener = await SystemSpeechInput.Listener(for: locale) else {
      throw Problem.noModel
    }
    guard
      let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [listener.module]),
      let ours = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(SoundPiece.rate), channels: 1,
        interleaved: true)
    else { throw Problem.noFormat }
    // The model stays in memory for a while, so that the next voice does not wait for it.
    let analyzer = SpeechAnalyzer(
      modules: [listener.module],
      options: SpeechAnalyzer.Options(priority: .utility, modelRetention: .lingering))
    let context = AnalysisContext()
    context.contextualStrings[.general] = names
    try await analyzer.setContext(context)
    try await analyzer.prepareToAnalyze(in: format)

    let reading = Task {
      var stable = ""
      func take(_ words: AttributedString, _ isFinal: Bool) {
        let words = String(words.characters)
        if isFinal { stable += words }
        updates.yield(TranscriptUpdate(stable: stable, tentative: isFinal ? "" : words))
      }
      switch listener {
      case .speech(let module):
        for try await result in module.results { take(result.text, result.isFinal) }
      case .dictation(let module):
        for try await result in module.results { take(result.text, result.isFinal) }
      }
    }
    do {
      try await withTaskCancellationHandler {
        try await feed(sounds, into: analyzer, from: ours, to: format)
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try await reading.value
      } onCancel: {
        reading.cancel()
      }
    } catch {
      reading.cancel()
      await analyzer.cancelAndFinishNow()
      throw error
    }
  }

  private static func feed(
    _ sounds: AsyncStream<[Int16]>, into analyzer: SpeechAnalyzer, from ours: AVAudioFormat,
    to format: AVAudioFormat
  ) async throws {
    let (inputs, input) = AsyncStream<AnalyzerInput>.makeStream()
    defer { input.finish() }
    try await analyzer.start(inputSequence: inputs)
    let converter = AnalyzerInputConverter(analyzerFormat: format)
    for await samples in sounds {
      try Task.checkCancellation()
      guard let sound = SystemMeetingWriter.buffer(samples, as: ours) else { continue }
      for next in try converter.convert(sound, at: nil) { input.yield(next) }
    }
    for rest in try converter.flush() { input.yield(rest) }
  }
}
