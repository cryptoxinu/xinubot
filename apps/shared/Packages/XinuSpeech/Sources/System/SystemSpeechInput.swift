import AVFAudio
import CoreMedia
import Foundation
import Speech
import XinuSpeech

/// The analyser of the system, which runs on the device. Sound goes from the microphone into it through memory and
/// nowhere else.
public actor SystemSpeechInput: SpeechInput {
  enum Problem: Error { case noMicrophone, noModel, notStarted, notWanted, unfinished }

  /// The newer model where the device and the language have it, else the one of the keyboard, which is on the device too.
  enum Listener {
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
        self = .speech(SpeechTranscriber(locale: known, preset: .progressiveTranscription))
      } else if let known = await DictationTranscriber.supportedLocale(equivalentTo: locale) {
        self = .dictation(DictationTranscriber(locale: known, preset: .progressiveLongDictation))
      } else {
        return nil
      }
    }
  }

  /// From about a tenth of a second on the words come fast enough, and a shorter piece is not promised.
  private static let piece: TimeInterval = 0.1

  private var engine: AVAudioEngine?
  private var analyzer: SpeechAnalyzer?
  private var sound: AsyncStream<AVReadOnlyAudioPCMBuffer>.Continuation?
  private var updates: AsyncThrowingStream<TranscriptUpdate, any Error>.Continuation?
  private var feeding: Task<Void, any Error>?
  private var reading: Task<Void, Never>?
  private var watching: Task<Void, Never>?
  public private(set) var latest = TranscriptUpdate.nothing
  private var saved: InterruptedSound?
  private var stable = ""
  /// What is not certain yet. Something is left here at the end only when the analyser gave up.
  private var tentative = ""
  private var hasFailed = false
  private var wish = TalkWish()
  /// Where the bot speaks while the owner is heard. Without one there is a microphone alone.
  private let room: SoundRoom?

  public init(in room: SoundRoom? = nil) { self.room = room }

  public nonisolated var voice: AsyncStream<Bool> {
    room?.voices.stream() ?? AsyncStream { $0.finish() }
  }

  public func availability(for locale: Locale) async -> SpeechAvailability {
    guard AVAudioApplication.shared.recordPermission != .denied else { return .microphoneDenied }
    guard let listener = await Listener(for: locale) else {
      let all = await DictationTranscriber.supportedLocales
      return SpeechTranscriber.isAvailable || !all.isEmpty ? .unsupportedLocale : .unsupportedDevice
    }
    return switch await AssetInventory.status(forModules: [listener.module]) {
    case .installed: .ready
    case .downloading: .downloading
    // The system does not say how large it is.
    case .supported: .needsDownload(bytes: nil)
    case .unsupported: .unsupportedLocale
    @unknown default: .unsupportedLocale
    }
  }

  public nonisolated func installAssets(for locale: Locale) -> AsyncThrowingStream<
    Double, any Error
  > {
    let (stream, progress) = AsyncThrowingStream<Double, any Error>.makeStream()
    let work = Task {
      do {
        guard let listener = await Listener(for: locale) else { throw Problem.noModel }
        try await Self.makeRoom(for: locale)
        if let request = try await AssetInventory.assetInstallationRequest(
          supporting: [listener.module])
        {
          let watch = request.progress.observe(\.fractionCompleted) { now, _ in
            progress.yield(now.fractionCompleted)
          }
          defer { watch.invalidate() }
          try await request.downloadAndInstall()
        }
        progress.finish()
      } catch { progress.finish(throwing: error) }
    }
    progress.onTermination = { _ in work.cancel() }
    return stream
  }

  /// An app holds a few languages at most. The one that was there longest goes for a new one.
  private static func makeRoom(for locale: Locale) async throws {
    let held = await AssetInventory.reservedLocales
    guard held.count >= AssetInventory.maximumReservedLocales,
      !held.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }),
      let oldest = held.first
    else { return }
    await AssetInventory.release(reservedLocale: oldest)
  }

  public func start(locale: Locale, for wish: TalkWish) async throws
    -> AsyncThrowingStream<TranscriptUpdate, any Error>
  {
    await cancel()
    guard let listener = await Listener(for: locale),
      let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [listener.module])
    else { throw Problem.noModel }
    let analyzer = SpeechAnalyzer(
      modules: [listener.module],
      options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .lingering))
    try await analyzer.prepareToAnalyze(in: format)
    guard wish.isWanted else { throw Problem.notWanted }

    let (sounds, sound) = AsyncStream<AVReadOnlyAudioPCMBuffer>.makeStream()
    let (inputs, input) = AsyncStream<AnalyzerInput>.makeStream()
    let (stream, updates) = AsyncThrowingStream<TranscriptUpdate, any Error>.makeStream()
    (self.analyzer, self.sound, self.updates, self.wish) = (analyzer, sound, updates, wish)
    (stable, tentative, hasFailed) = ("", "", false)
    latest = .nothing
    let tail = room == nil ? nil : InterruptedSound(locale)
    saved = tail
    feeding = Task { try await Self.feed(sounds, into: input, as: format, keeping: tail) }
    reading = Task { await self.read(listener, of: analyzer, into: updates) }
    do {
      try await analyzer.start(inputSequence: inputs)
      // Each wait above was long enough for the owner to let go, or for the app to go away.
      if let room { try await room.open(hearing: sound) } else { try listen() }
      guard wish.isWanted, self.analyzer === analyzer else { throw Problem.notWanted }
    } catch {
      if self.analyzer === analyzer { await cancel() }
      throw error
    }
    return stream
  }

  /// Turns what the microphone gives into what the model takes. Another microphone may give it another way.
  private static func feed(
    _ sounds: AsyncStream<AVReadOnlyAudioPCMBuffer>,
    into input: AsyncStream<AnalyzerInput>.Continuation,
    as format: AVAudioFormat, keeping tail: InterruptedSound?
  ) async throws {
    defer { input.finish() }
    var from: AVAudioFormat?
    var converter = AnalyzerInputConverter(analyzerFormat: format)
    for await piece in sounds {
      if let from, from != piece.format {
        for rest in try converter.flush() { input.yield(rest) }
        converter = AnalyzerInputConverter(analyzerFormat: format)
      }
      from = piece.format
      let buffer = AVAudioPCMBuffer(copying: piece)
      if let tail { await tail.keep(VoiceSound.first(of: buffer), at: buffer.format.sampleRate) }
      for next in try converter.convert(buffer, at: nil) {
        input.yield(next)
      }
    }
    for rest in try converter.flush() { input.yield(rest) }
  }

  private func read(
    _ listener: Listener, of analyzer: SpeechAnalyzer,
    into updates: AsyncThrowingStream<TranscriptUpdate, any Error>.Continuation
  ) async {
    func take(_ words: AttributedString, _ isFinal: Bool, _ range: CMTimeRange) {
      // What an earlier turn still says is not for this one.
      guard self.analyzer === analyzer else { return }
      let words = String(words.characters)
      if isFinal { stable += words }
      tentative = isFinal ? "" : words
      let start = range.start.millis
      let end = range.end.millis
      latest = TranscriptUpdate(
        stable: stable, tentative: tentative, span: start < end ? start..<end : nil)
      updates.yield(latest)
    }
    do {
      switch listener {
      case .speech(let module):
        for try await result in module.results { take(result.text, result.isFinal, result.range) }
      case .dictation(let module):
        for try await result in module.results { take(result.text, result.isFinal, result.range) }
      }
      updates.finish()
    } catch {
      if self.analyzer === analyzer { hasFailed = true }
      updates.finish(throwing: error)
    }
  }

  // MARK: The microphone

  private func listen() throws {
    guard wish.isWanted else { throw Problem.notWanted }
    let engine = AVAudioEngine()
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0, let sound else {
      throw Problem.noMicrophone
    }
    try engine.inputNode.installAudioTap(
      onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * Self.piece), format: format
    ) { piece, _ in sound.yield(piece) }
    engine.prepare()
    try engine.start()
    self.engine = engine
    let changes = NotificationCenter.default
      .notifications(named: .AVAudioEngineConfigurationChange, object: engine).map { _ in }
    watching = Task { for await _ in changes { self.changed() } }
  }

  /// Another microphone, or another rate. The turn goes on with it, or ends with what was heard.
  private func changed() {
    guard engine != nil else { return }
    silence()
    do { try listen() } catch { updates?.finish(throwing: error) }
  }

  private func silence() {
    watching?.cancel()
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    (engine, watching) = (nil, nil)
  }

  /// What the analyser still held back is on its way when this returns.
  public func settle() async {
    guard let analyzer else { return }
    try? await analyzer.finalize(through: nil)
    for _ in 0..<Self.looks where self.analyzer === analyzer && !tentative.isEmpty {
      try? await Task.sleep(for: .milliseconds(10))
    }
  }
  private static let looks = 30

  public func finish() async throws -> String {
    // The microphone goes off before anything is waited for.
    silence()
    await room?.close()
    sound?.finish()
    guard let analyzer else { throw Problem.notStarted }
    try await feeding?.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    await reading?.value
    // It took too long, and the next turn has begun.
    guard self.analyzer === analyzer else { throw Problem.notStarted }
    defer { forget() }
    guard !hasFailed, tentative.allSatisfy(\.isWhitespace) else { throw Problem.unfinished }
    return stable
  }

  public func interruptedSpeech() async -> SpeechRetry? {
    await saved?.reader(after: latest.span?.upperBound ?? 0)
  }

  public func cancel() async {
    saved = nil
    latest = .nothing
    silence()
    await room?.close()
    sound?.finish()
    updates?.finish()
    feeding?.cancel()
    reading?.cancel()
    let analyzer = analyzer
    forget()
    await analyzer?.cancelAndFinishNow()
  }

  private func forget() {
    (analyzer, sound, updates, feeding, reading, stable) = (nil, nil, nil, nil, nil, "")
  }
}

/// A rolling copy of the last few seconds in memory. A failed finalization can leave no text at all.
/// The reader owns only the unrecognized tail. Nothing here can start recording or send a message.
private actor InterruptedSound {
  private var slower = SlowerSound()
  private var chunks: [[Int16]] = []
  private var count = 0
  private var dropped = 0
  private let locale: Locale

  init(_ locale: Locale) { self.locale = locale }

  func keep(_ sound: [Float], at rate: Double) {
    let samples = slower.take(sound, rate: rate)
    guard !samples.isEmpty else { return }
    chunks.append(samples)
    count += samples.count
    while count > 20 * SoundPiece.rate {
      let gone = chunks.removeFirst().count
      dropped += gone
      count -= gone
    }
  }

  func reader(after milliseconds: Int) -> SpeechRetry? {
    let skip = max(0, milliseconds * SoundPiece.rate / 1000 - dropped)
    guard count > skip else { return nil }
    let tail = Array(chunks.joined().dropFirst(skip))
    return { [locale] in await SystemNameWriter().recover(tail, in: locale) }
  }
}

/// The question of the system, the same on both devices.
public struct SystemMicrophone: Microphone {
  public init() {}

  public var permission: MicrophonePermission {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: .granted
    case .denied: .denied
    case .undetermined: .notAsked
    @unknown default: .denied
    }
  }

  public func ask() async -> Bool { await AVAudioApplication.requestRecordPermission() }
}
