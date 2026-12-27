import AVFAudio
import CoreMedia
import Foundation
import Speech

/// What was said, and from when to when, in thousandths of a second from the start of the piece.
public struct HeardLine: Codable, Equatable, Sendable {
  public let at: Int
  public let end: Int
  public let text: String
  public init(at: Int, end: Int, text: String) { (self.at, self.end, self.text) = (at, end, text) }
}
public struct Heard: Sendable {
  public enum State: String, Codable, Sendable {
    case heard
    /// The system has a model for the language, and it is not on this Mac.
    case noModel = "no_model"
    case noLanguage = "no_language"
  }
  public let state: State
  public let lines: [HeardLine]
  public let language: String
}

/// The recogniser of the system, which runs on this Mac: the newer model where the language has it, else the one of the
/// keyboard. The same choice as the apps make for the microphone (L26).
private enum Listener: Sendable {
  case speech(SpeechTranscriber)
  case dictation(DictationTranscriber)

  static func of(_ locale: Locale) async -> (Listener, Locale)? {
    if SpeechTranscriber.isAvailable,
      let known = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
    {
      let module = SpeechTranscriber(
        locale: known, transcriptionOptions: [], reportingOptions: [],
        attributeOptions: [.audioTimeRange])
      return (.speech(module), known)
    }
    guard let known = await DictationTranscriber.supportedLocale(equivalentTo: locale) else {
      return nil
    }
    let module = DictationTranscriber(
      locale: known, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [],
      attributeOptions: [.audioTimeRange])
    return (.dictation(module), known)
  }
  var module: any SpeechModule {
    switch self {
    case .speech(let module): module
    case .dictation(let module): module
    }
  }
  func lines() async throws -> [HeardLine] {
    var found: [HeardLine] = []
    switch self {
    case .speech(let module):
      for try await said in module.results { found += linesOf(said.text, in: said.range) }
    case .dictation(let module):
      for try await said in module.results { found += linesOf(said.text, in: said.range) }
    }
    return found
  }
}

/// Writes down what is said in samples that `soundPiece` has made. `load`: the model of the language is loaded from the
/// system's own source when it is not there.
public func hear(_ samples: Data, language: String?, load: Bool) async throws -> Heard {
  let locale = language.map { Locale(identifier: $0) } ?? Locale.current
  guard let (listener, known) = await Listener.of(locale) else {
    return Heard(state: .noLanguage, lines: [], language: locale.identifier(.bcp47))
  }
  let name = known.identifier(.bcp47)
  if await AssetInventory.status(forModules: [listener.module]) != .installed {
    guard load else { return Heard(state: .noModel, lines: [], language: name) }
    try await install(for: listener.module, known)
  }
  guard !samples.isEmpty else { return Heard(state: .heard, lines: [], language: name) }
  guard
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [listener.module])
  else { throw MediaFault(.notNow, "the recogniser of this Mac is not ready") }
  let analyzer = SpeechAnalyzer(modules: [listener.module])
  async let lines = listener.lines()
  let inputs = try inputs(of: samples, as: format)
  let (sequence, input) = AsyncStream<AnalyzerInput>.makeStream()
  for one in inputs { input.yield(one) }
  input.finish()
  _ = try await analyzer.analyzeSequence(sequence)
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  return Heard(state: .heard, lines: try await lines, language: name)
}

/// An app holds a few languages at most. The one that was there longest goes for a new one.
private func install(for module: any SpeechModule, _ locale: Locale) async throws {
  let held = await AssetInventory.reservedLocales
  if held.count >= AssetInventory.maximumReservedLocales,
    !held.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }),
    let oldest = held.first
  {
    await AssetInventory.release(reservedLocale: oldest)
  }
  try await AssetInventory.assetInstallationRequest(supporting: [module])?.downloadAndInstall()
}

private func inputs(of samples: Data, as format: AVAudioFormat) throws -> [AnalyzerInput] {
  let count = samples.count / 2
  guard
    let own = AVAudioFormat(
      commonFormat: .pcmFormatInt16, sampleRate: Double(SoundLimits.rate), channels: 1,
      interleaved: true),
    let buffer = AVAudioPCMBuffer(pcmFormat: own, frameCapacity: AVAudioFrameCount(count)),
    let room = buffer.int16ChannelData
  else { throw MediaFault(.notNow, "there is no room for the sound") }
  buffer.frameLength = AVAudioFrameCount(count)
  samples.withUnsafeBytes { bytes in
    for n in 0..<count {
      room[0][n] = Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: n * 2, as: Int16.self))
    }
  }
  let converter = AnalyzerInputConverter(analyzerFormat: format)
  return try converter.convert(buffer, at: nil) + converter.flush()
}

/// So long a line may get before the next word begins one of its own, so that a time leads to the place.
private let longLine = 15_000

/// Sentences, each with its time. A part without a time of its own belongs to what stands before it.
public func linesOf(_ text: AttributedString, in range: CMTimeRange) -> [HeardLine] {
  var lines: [HeardLine] = []
  var (at, end, words) = (nil as Int?, thousandths(range.start), "")
  func close() {
    let said = words.trimmingCharacters(in: .whitespacesAndNewlines)
    if !said.isEmpty { lines.append(HeardLine(at: at ?? end, end: end, text: said)) }
    (at, words) = (nil, "")
  }
  for (time, part) in text.runs[\.audioTimeRange] {
    let said = String(text[part].characters)
    if let time {
      if let at, thousandths(time.start) - at > longLine { close() }
      at = at ?? thousandths(time.start)
      end = max(end, thousandths(time.end))
    }
    words += said
    if let last = said.trimmingCharacters(in: .whitespaces).last, ".?!。？！".contains(last) {
      close()
    }
  }
  if at == nil && lines.isEmpty { (at, end) = (thousandths(range.start), thousandths(range.end)) }
  close()
  return lines
}
private func thousandths(_ time: CMTime) -> Int {
  time.isNumeric ? max(0, Int((time.seconds * 1000).rounded())) : 0
}
