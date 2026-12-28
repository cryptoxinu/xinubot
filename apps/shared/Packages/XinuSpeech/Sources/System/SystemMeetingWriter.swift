import AVFAudio
import CoreMedia
import Foundation
import Speech
import XinuSpeech

/// The analyser of the system writes down a meeting on this device. It is slower than the one that hears the owner, and
/// says each thing once, when it is certain.
public struct SystemMeetingWriter: MeetingWriter {
  enum Problem: Error { case noModel, noFormat }

  private enum Listener: Sendable {
    case speech(SpeechTranscriber)
    case dictation(DictationTranscriber)

    var module: any SpeechModule {
      switch self {
      case .speech(let module): module
      case .dictation(let module): module
      }
    }

    init?(for locale: Locale) async {
      if SpeechTranscriber.isAvailable,
        let known = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
      {
        self = .speech(SpeechTranscriber(locale: known, preset: .transcription))
      } else if let known = await DictationTranscriber.supportedLocale(equivalentTo: locale) {
        self = .dictation(DictationTranscriber(locale: known, preset: .timeIndexedLongDictation))
      } else {
        return nil
      }
    }
  }

  public init() {}

  public func availability(for locale: Locale) async -> SpeechAvailability {
    guard let listener = await Listener(for: locale) else { return .unsupportedLocale }
    return switch await AssetInventory.status(forModules: [listener.module]) {
    case .installed: .ready
    case .downloading: .downloading
    case .supported: .needsDownload(bytes: nil)
    case .unsupported: .unsupportedLocale
    @unknown default: .unsupportedLocale
    }
  }

  public func makeReady(for locale: Locale) async throws {
    guard let listener = await Listener(for: locale) else { throw Problem.noModel }
    guard await AssetInventory.status(forModules: [listener.module]) != .installed else { return }
    for try await _ in SystemSpeechInput().installAssets(for: locale) {}
    let request = try await AssetInventory.assetInstallationRequest(supporting: [listener.module])
    try await request?.downloadAndInstall()
  }

  public func write(
    _ sounds: AsyncStream<SoundPiece>, of who: HeardBy, in locale: Locale
  ) -> AsyncThrowingStream<HeardWords, any Error> {
    let (stream, words) = AsyncThrowingStream<HeardWords, any Error>.makeStream()
    let work = Task {
      do {
        try await Self.write(sounds, of: who, in: locale, into: words)
        words.finish()
      } catch { words.finish(throwing: error) }
    }
    words.onTermination = { _ in work.cancel() }
    return stream
  }

  private static func write(
    _ sounds: AsyncStream<SoundPiece>, of who: HeardBy, in locale: Locale,
    into words: AsyncThrowingStream<HeardWords, any Error>.Continuation
  ) async throws {
    guard let listener = await Listener(for: locale) else { throw Problem.noModel }
    guard
      let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [listener.module]),
      let ours = AVAudioFormat(
        commonFormat: .pcmFormatInt16, sampleRate: Double(SoundPiece.rate), channels: 1,
        interleaved: true)
    else { throw Problem.noFormat }
    let analyzer = SpeechAnalyzer(
      modules: [listener.module],
      options: SpeechAnalyzer.Options(priority: .utility, modelRetention: .lingering))
    try await analyzer.prepareToAnalyze(in: format)

    let reading = Task {
      func take(_ text: AttributedString, _ range: CMTimeRange) {
        words.yield(
          HeardWords(
            who: who, at: range.start.millis, until: range.end.millis,
            text: String(text.characters)))
      }
      switch listener {
      case .speech(let module):
        for try await result in module.results where result.isFinal {
          take(result.text, result.range)
        }
      case .dictation(let module):
        for try await result in module.results where result.isFinal {
          take(result.text, result.range)
        }
      }
    }
    do {
      try await withTaskCancellationHandler {
        try await feed(sounds, into: analyzer, from: ours, to: format) { time in
          words.yield(HeardWords(who: who, at: time, until: time, text: ""))
        }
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

  /// A pause so long is a good place to make all before it certain.
  private static let pause = 1_000
  /// Not after every short pause.
  private static let step = 10_000

  /// Hands over one piece after the other, each with its time, so that a gap in the sound stays a gap in the transcript.
  /// `isDone` hears up to when nothing more can come.
  private static func feed(
    _ sounds: AsyncStream<SoundPiece>, into analyzer: SpeechAnalyzer, from ours: AVAudioFormat,
    to format: AVAudioFormat, isDone: (Int) -> Void
  ) async throws {
    let (inputs, input) = AsyncStream<AnalyzerInput>.makeStream()
    defer { input.finish() }
    try await analyzer.start(inputSequence: inputs)
    var converter = AnalyzerInputConverter(analyzerFormat: format)
    var (level, quiet, certain, before) = (VoiceLevel(), 0, 0, 0)
    var last: Int?
    for await piece in sounds {
      try Task.checkCancellation()
      if let last, last != piece.at {
        for rest in try converter.flush() { input.yield(rest) }
        converter = AnalyzerInputConverter(analyzerFormat: format)
      }
      guard let sound = buffer(piece.samples, as: ours) else { continue }
      let at = AVAudioTime(
        sampleTime: AVAudioFramePosition(piece.at * SoundPiece.rate / 1000),
        atRate: Double(SoundPiece.rate))
      for next in try converter.convert(sound, at: at) { input.yield(next) }
      last = piece.ends
      quiet = level.wasOn(piece.samples) ? 0 : quiet + piece.ends - piece.at
      if quiet >= pause, piece.ends - before >= step {
        try await analyzer.finalize(through: nil)
        // The words of before were on their way while these seconds went by. Those of now may still be.
        if certain > 0 { isDone(certain) }
        (certain, before) = (before, piece.ends)
      }
    }
    for rest in try converter.flush() { input.yield(rest) }
  }

  private static func buffer(_ samples: [Int16], as form: AVAudioFormat) -> AVAudioPCMBuffer? {
    let count = AVAudioFrameCount(samples.count)
    guard count > 0, let sound = AVAudioPCMBuffer(pcmFormat: form, frameCapacity: count),
      let room = sound.int16ChannelData?[0]
    else { return nil }
    for (at, sample) in samples.enumerated() { room[at] = sample }
    sound.frameLength = count
    return sound
  }
}

extension CMTime {
  fileprivate var millis: Int { isNumeric ? max(0, Int((seconds * 1000).rounded())) : 0 }
}

extension VoiceLevel {
  /// Whether somebody spoke anywhere in this piece.
  fileprivate mutating func wasOn(_ samples: [Int16]) -> Bool {
    let step = SoundPiece.rate / 20
    var wasOn = isOn
    for start in stride(from: 0, to: samples.count, by: step) {
      let part = samples[start..<min(start + step, samples.count)]
      _ = take(part.map { Float($0) / Float(Int16.max) }, rate: Double(SoundPiece.rate))
      wasOn = wasOn || isOn
    }
    return wasOn
  }
}
