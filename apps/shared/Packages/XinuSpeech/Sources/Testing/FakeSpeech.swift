#if DEBUG
  import Foundation
  import Synchronization
  import XinuSpeech

  /// Hears what a test or the demo tells it, and keeps account of the microphone.
  public final class FakeSpeechInput: SpeechInput {
    private struct State {
      var availability = SpeechAvailability.ready
      var updates: AsyncThrowingStream<TranscriptUpdate, any Error>.Continuation?
      var words = ""
      var starts = 0
      var fails = false
      var finishes = true
      var download: AsyncThrowingStream<Double, any Error>.Continuation?
      var script: [TranscriptUpdate] = []
    }
    private let state = Mutex(State())

    public init(_ script: [TranscriptUpdate] = []) { state.withLock { $0.script = script } }

    public var isOn: Bool { state.withLock { $0.updates != nil } }
    public var starts: Int { state.withLock { $0.starts } }
    public func answers(_ availability: SpeechAvailability) {
      state.withLock { $0.availability = availability }
    }
    public func failsToStart() { state.withLock { $0.fails = true } }
    /// The analyser never gives its final words.
    public func neverFinishes() { state.withLock { $0.finishes = false } }

    public func hears(_ stable: String, _ tentative: String = "") {
      state.withLock {
        $0.words = stable + tentative
        _ = $0.updates?.yield(TranscriptUpdate(stable: stable, tentative: tentative))
      }
    }
    /// The stream ends although nobody asked for that.
    public func breaks() {
      state.withLock {
        $0.updates?.finish(throwing: CancellationError())
        $0.updates = nil
      }
    }

    public func availability(for locale: Locale) async -> SpeechAvailability {
      state.withLock { $0.availability }
    }

    public func installAssets(for locale: Locale) -> AsyncThrowingStream<Double, any Error> {
      let (stream, download) = AsyncThrowingStream<Double, any Error>.makeStream()
      state.withLock { $0.download = download }
      return stream
    }
    public func downloads(_ part: Double) {
      _ = state.withLock { $0.download }?.yield(part)
      if part >= 1 {
        answers(.ready)
        state.withLock { $0.download }?.finish()
      }
    }
    public func failsToDownload() {
      state.withLock { $0.download }?.finish(throwing: CancellationError())
    }

    public func start(locale: Locale) async throws
      -> AsyncThrowingStream<TranscriptUpdate, any Error>
    {
      let (stream, updates) = AsyncThrowingStream<TranscriptUpdate, any Error>.makeStream()
      let script = try state.withLock { state in
        if state.fails { throw CancellationError() }
        state.starts += 1
        state.updates = updates
        state.words = ""
        return state.script
      }
      for update in script { hears(update.stable, update.tentative) }
      return stream
    }

    public func finish() async throws -> String {
      let (words, finishes) = state.withLock { state in
        defer { state.updates = nil }
        state.updates?.finish()
        return (state.words, state.finishes)
      }
      if !finishes { try await Task.sleep(for: .seconds(3600)) }
      return words
    }

    public func cancel() async {
      state.withLock {
        $0.updates?.finish()
        $0.updates = nil
      }
    }
  }

  /// Says nothing and notes what it would say. A sentence is over when a test says so, or at once.
  public final class FakeSpeechOutput: SpeechOutput, SystemVoices {
    private struct State {
      var said: [SpokenText] = []
      var stops = 0
      var holds = false
      var hasVoice = true
      var talking: CheckedContinuation<Void, Never>?
    }
    private let state = Mutex(State())
    private let voices: [SystemVoice]

    public init(
      voices: [SystemVoice] = [
        SystemVoice(id: "one", name: "Ava", language: "en-US", quality: .enhanced),
        SystemVoice(id: "two", name: "Evan", language: "en-US", quality: .enhanced),
        SystemVoice(id: "three", name: "Zoe", language: "en-US", quality: .enhanced),
      ]
    ) { self.voices = voices }

    public var said: [String] { state.withLock { $0.said.map(\.text) } }
    public var all: [SpokenText] { state.withLock { $0.said } }
    public var stops: Int { state.withLock { $0.stops } }
    /// Each sentence lasts until `ends`.
    public func holds() { state.withLock { $0.holds = true } }
    public func ends() {
      let talking = state.withLock { state in
        defer { state.talking = nil }
        return state.talking
      }
      talking?.resume()
    }
    public func hasNoVoice() { state.withLock { $0.hasVoice = false } }

    public func speak(_ sentence: SpokenText) async throws {
      guard state.withLock({ $0.hasVoice }) else { throw SpeechOutputError.noVoice }
      let holds = state.withLock { state in
        state.said.append(sentence)
        return state.holds
      }
      guard holds else { return }
      await withCheckedContinuation { talking in state.withLock { $0.talking = talking } }
    }
    public func stopNow() async {
      state.withLock { $0.stops += 1 }
      ends()
    }
    public func all() -> [SystemVoice] { voices }
  }

  /// The sound of a device: where it comes out, and what takes it away.
  public final class FakeAudio: AudioSessionController, Microphone {
    private struct State {
      var isPrivate = true
      var isInCall = false
      var isListening = false
      var isSpeaking = false
      var permission = MicrophonePermission.granted
      var allows = true
      var listeners: [AsyncStream<AudioEvent>.Continuation] = []
    }
    private let state = Mutex(State())

    public init(permission: MicrophonePermission = .granted, allows: Bool = true) {
      state.withLock { ($0.permission, $0.allows) = (permission, allows) }
    }

    public var isListening: Bool { state.withLock { $0.isListening } }
    public var isSpeaking: Bool { state.withLock { $0.isSpeaking } }
    public var hasListener: Bool { state.withLock { !$0.listeners.isEmpty } }
    public var privateRoute: Bool { state.withLock { $0.isPrivate } }
    public var isInCall: Bool { state.withLock { $0.isInCall } }

    public func headphones(_ areIn: Bool) {
      state.withLock { $0.isPrivate = areIn }
      happens(.routeChanged)
    }
    public func call(_ isOn: Bool) {
      state.withLock { $0.isInCall = isOn }
      happens(.callChanged)
    }
    public func happens(_ event: AudioEvent) {
      for listener in state.withLock({ $0.listeners }) { listener.yield(event) }
    }
    public var events: AsyncStream<AudioEvent> {
      let (stream, listener) = AsyncStream<AudioEvent>.makeStream()
      state.withLock { $0.listeners.append(listener) }
      return stream
    }

    public func beginListening() async throws { state.withLock { $0.isListening = true } }
    public func endListening() async { state.withLock { $0.isListening = false } }
    public func beginSpeaking() async { state.withLock { $0.isSpeaking = true } }
    public func endSpeaking() async { state.withLock { $0.isSpeaking = false } }

    public var permission: MicrophonePermission { state.withLock { $0.permission } }
    public func ask() async -> Bool {
      state.withLock {
        $0.permission = $0.allows ? .granted : .denied
        return $0.allows
      }
    }
  }
#endif
