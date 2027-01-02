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
      var holds = false
      var starting: CheckedContinuation<Void, Never>?
      var end = End.words
      var download: AsyncThrowingStream<Double, any Error>.Continuation?
      var script: [TranscriptUpdate] = []
      var last = TranscriptUpdate.nothing
      var settles = true
      var late = ""
    }
    /// What the analyser does when it is asked for the last words.
    public enum End: Sendable { case words, fails, never }
    private let state = Mutex(State())
    private let voices = FakeVoice()

    public init(_ script: [TranscriptUpdate] = []) { state.withLock { $0.script = script } }

    public var latest: TranscriptUpdate {
      state.withLock {
        $0.late.isEmpty ? $0.last : TranscriptUpdate(stable: $0.words, tentative: $0.late)
      }
    }

    private let saved = Mutex<String?>(nil)
    public func savesSound(_ words: String) { saved.withLock { $0 = words } }
    public func interruptedSpeech() async -> SpeechRetry? {
      guard let words = saved.withLock({ $0 }) else { return nil }
      return { words }
    }

    public var isOn: Bool { state.withLock { $0.updates != nil } }
    public var starts: Int { state.withLock { $0.starts } }
    public func answers(_ availability: SpeechAvailability) {
      state.withLock { $0.availability = availability }
    }
    public func failsToStart() { state.withLock { $0.fails = true } }
    /// Getting ready lasts until `goesOn`.
    public func holds() { state.withLock { $0.holds = true } }
    public var isStarting: Bool { state.withLock { $0.starting != nil } }
    public func goesOn() {
      let starting = state.withLock { state in
        defer { state.starting = nil }
        return state.starting
      }
      starting?.resume()
    }
    public func finishes(with end: End) { state.withLock { $0.end = end } }
    /// Said already, and in no update until the analyser is asked for the last words.
    public func hearsLate(_ words: String) { state.withLock { $0.late = words } }

    public func hears(_ stable: String, _ tentative: String = "", span: Range<Int>? = nil) {
      state.withLock {
        $0.words = stable + tentative
        $0.last = TranscriptUpdate(stable: stable, tentative: tentative, span: span)
        _ = $0.updates?.yield($0.last)
      }
    }
    /// Somebody begins to speak, or is quiet again.
    public func isLoud(_ isOn: Bool) { voices.tell(isOn) }
    public var voice: AsyncStream<Bool> { voices.stream() }
    /// The last words never become certain.
    public func neverSettles() { state.withLock { $0.settles = false } }
    public func settle() async {
      let (last, settles) = state.withLock { ($0.last, $0.settles) }
      guard settles else { return (try? await Task.sleep(for: .seconds(3600))) ?? () }
      if !last.tentative.isEmpty { hears(last.stable + last.tentative) }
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

    public func start(locale: Locale, for wish: TalkWish) async throws
      -> AsyncThrowingStream<TranscriptUpdate, any Error>
    {
      if state.withLock({ $0.holds }) {
        await withCheckedContinuation { starting in state.withLock { $0.starting = starting } }
      }
      guard wish.isWanted else { throw CancellationError() }
      let (stream, updates) = AsyncThrowingStream<TranscriptUpdate, any Error>.makeStream()
      let script = try state.withLock { state in
        if state.fails { throw CancellationError() }
        state.starts += 1
        state.updates = updates
        (state.words, state.last, state.late) = ("", .nothing, "")
        return state.script
      }
      for update in script { hears(update.stable, update.tentative) }
      return stream
    }

    public func finish() async throws -> String {
      let (words, end) = state.withLock { state in
        defer { state.updates = nil }
        state.updates?.finish()
        return (state.words + state.late, state.end)
      }
      switch end {
      case .words: return words
      case .fails: throw CancellationError()
      case .never:
        try await Task.sleep(for: .seconds(3600))
        return words
      }
    }

    public func cancel() async {
      state.withLock {
        $0.updates?.finish()
        $0.updates = nil
      }
    }
  }

  private final class FakeVoice: Sendable {
    private struct State {
      var isOn = false
      var listeners: [AsyncStream<Bool>.Continuation] = []
    }
    private let state = Mutex(State())

    func tell(_ isOn: Bool) {
      let listeners = state.withLock { state in
        state.isOn = isOn
        return state.listeners
      }
      for listener in listeners { listener.yield(isOn) }
    }
    func stream() -> AsyncStream<Bool> {
      let (stream, listener) = AsyncStream<Bool>.makeStream()
      state.withLock { $0.listeners.append(listener) }
      return stream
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
      var isHeld = false
      var prepared: [String] = []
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
    public var sentences: [SpokenText] { state.withLock { $0.said } }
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
    /// It waits in the middle of a sentence.
    public var isHeld: Bool { state.withLock { $0.isHeld } }
    public var prepared: [String] { state.withLock { $0.prepared } }
    public func prepare(_ sentence: SpokenText) async {
      state.withLock { $0.prepared.append(sentence.text) }
    }
    public func hold() async { state.withLock { $0.isHeld = true } }
    public func goOn() async { state.withLock { $0.isHeld = false } }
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
      state.withLock {
        $0.stops += 1
        $0.isHeld = false
      }
      ends()
    }
    public func all() -> [SystemVoice] { voices }
  }

  /// The sound of a device: where it comes out, and what takes it away.
  public final class FakeAudio: AudioSessionController, Microphone {
    private struct State {
      var way = SoundWay.headphones
      var isMicrophoneWorn = true
      var isInCall = false
      var isListening = false
      var isSpeaking = false
      var call: Bool?
      var permission = MicrophonePermission.granted
      var allows = true
      var socket = 0
      var asking: CheckedContinuation<Void, Never>?
      var holdsAnswer = false
    }
    private let state = Mutex(State())
    private let listeners = AudioEvents()
    private let away: Away

    public init(
      permission: MicrophonePermission = .granted, allows: Bool = true,
      way: SoundWay = .headphones
    ) {
      away = Away(listeners)
      state.withLock { ($0.permission, $0.allows, $0.way) = (permission, allows, way) }
    }

    public var isListening: Bool { state.withLock { $0.isListening } }
    public var isSpeaking: Bool { state.withLock { $0.isSpeaking } }
    /// Whether the owner speaks in the call that this device has the sound of. Nil: it has none.
    public var speaksInCall: Bool? { state.withLock { $0.call } }
    public var hasListener: Bool { listeners.hasListener }
    public var way: SoundWay { state.withLock { $0.way } }
    public var isMicrophoneWorn: Bool { state.withLock { $0.isMicrophoneWorn } }
    /// The headphones have no microphone of their own.
    public func hearsTheRoom() { state.withLock { $0.isMicrophoneWorn = false } }
    public var route: String { state.withLock { "\($0.way) \($0.socket)" } }
    public var isInCall: Bool { state.withLock { $0.isInCall } }
    public var isAway: Bool { away.isAway }
    public var isShut: Bool { away.isShut }

    public func headphones(_ areIn: Bool) { plays(over: areIn ? .headphones : .open) }
    public func plays(over way: SoundWay) {
      state.withLock { $0.way = way }
      happens(.routeChanged)
    }
    /// The same device, and sound comes out of another part of it.
    public func changesSocket() {
      state.withLock { $0.socket += 1 }
      happens(.routeChanged)
    }
    public func leaves(_ reason: Away.Reason = .behind) { away.begins(reason) }
    public func returns() { away.returns() }
    public func call(_ isOn: Bool) {
      state.withLock { $0.isInCall = isOn }
      happens(.callChanged)
    }
    public func happens(_ event: AudioEvent) { listeners.tell(event) }
    public var events: AsyncStream<AudioEvent> { listeners.stream() }

    public func beginListening() async throws { state.withLock { $0.isListening = true } }
    public func endListening() async { state.withLock { $0.isListening = false } }
    public func beginSpeaking() async { state.withLock { $0.isSpeaking = true } }
    public func endSpeaking() async { state.withLock { $0.isSpeaking = false } }
    public func beginCall(speaks: Bool) async throws { state.withLock { $0.call = speaks } }
    public func endCall() async { state.withLock { $0.call = nil } }

    public var permission: MicrophonePermission { state.withLock { $0.permission } }
    public func permits(_ permission: MicrophonePermission) {
      state.withLock { $0.permission = permission }
    }
    /// The question of the system stays open until `answers`.
    public func holdsAnswer() { state.withLock { $0.holdsAnswer = true } }
    public var isAsking: Bool { state.withLock { $0.asking != nil } }
    public func answers() {
      let asking = state.withLock { state in
        defer { state.asking = nil }
        return state.asking
      }
      asking?.resume()
    }
    public func ask() async -> Bool {
      if state.withLock({ $0.holdsAnswer }) {
        await withCheckedContinuation { asking in state.withLock { $0.asking = asking } }
      }
      return state.withLock {
        $0.permission = $0.allows ? .granted : .denied
        return $0.allows
      }
    }
  }
#endif
