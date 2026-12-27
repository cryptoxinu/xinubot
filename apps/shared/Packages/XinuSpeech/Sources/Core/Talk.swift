import Foundation
import Observation
import XinuProtocol

/// One turn by voice after the other: listening, the words, and the reply read aloud. There is one for the whole app,
/// as there is one microphone.
@MainActor @Observable
public final class Talk: TalkSession {
  /// A shorter press is a tap, and listening goes on until the next one.
  public nonisolated static let tap: Duration = .milliseconds(300)
  public nonisolated static let longestSilence: Duration = .seconds(60)
  public nonisolated static let longestTurn: Duration = .seconds(300)
  /// So long the owner can take back what goes by itself.
  public nonisolated static let undo: Duration = .seconds(3)
  /// After this the words that are certain count as all of them.
  public nonisolated static let longestFinish: Duration = .seconds(4)

  public private(set) var state: TalkState = .idle
  public private(set) var question: TalkQuestion?
  public private(set) var note: TalkNote?
  public private(set) var heard = TranscriptUpdate.nothing
  /// The words go by themselves in a moment, unless the owner takes that back.
  public private(set) var isLeaving = false
  /// Listening goes on without a finger on the button.
  public private(set) var isHandsFree = false
  public private(set) var isInCall = false
  /// Where sound comes out, as it was when somebody last looked.
  public private(set) var way: SoundWay

  private let input: any SpeechInput
  private let output: any SpeechOutput
  private let audio: any AudioSessionController
  private let microphone: any Microphone
  private let settings: TalkSettings
  private let clock: any Clock<Duration>
  @ObservationIgnored public private(set) weak var sink: (any TurnSink)?

  /// What belongs to an earlier turn finds another number here and does nothing.
  @ObservationIgnored private var turn = 0
  @ObservationIgnored private var isHeld = false
  @ObservationIgnored private var isLongPress = false
  @ObservationIgnored private var works: [Task<Void, Never>] = []
  @ObservationIgnored private var silence: Task<Void, Never>?
  /// Taking the microphone. Whoever lets go of it waits for that first.
  @ObservationIgnored private var opening:
    Task<AsyncThrowingStream<TranscriptUpdate, any Error>, any Error>?
  /// Letting go of the microphone. The next turn waits for it.
  @ObservationIgnored private var closing: Task<Void, Never>?
  @ObservationIgnored private var download: Task<Void, Never>?

  @ObservationIgnored private var waiting: [SpokenText] = []
  @ObservationIgnored private var speaker: Task<Void, Never>?
  /// Where the reply began to come out.
  @ObservationIgnored private var spokeOver = SoundWay.open
  /// The voice that is heard as a sample.
  public private(set) var sampling: String?
  /// The owner ended it, or the headphones went away. The rest of this reply is not read either.
  public private(set) var isSilenced = false

  public init(
    input: any SpeechInput, output: any SpeechOutput, audio: any AudioSessionController,
    microphone: any Microphone, settings: TalkSettings,
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.input = input
    self.output = output
    self.audio = audio
    self.microphone = microphone
    self.settings = settings
    self.clock = clock
    way = audio.way
    isInCall = audio.isInCall
  }

  /// Runs for as long as a talk is on screen.
  public func follow() async {
    isInCall = audio.isInCall
    lookAround()
    for await event in audio.events { take(event) }
  }

  /// The next words go to this talk. Those of another one stay where they were said.
  public func turn(to sink: (any TurnSink)?) {
    guard sink !== self.sink else { return }
    leave()
    (self.sink, isSilenced) = (sink, false)
    (state, note, question) = (.idle, nil, downloadGoesOn ? question : nil)
  }

  // MARK: The button

  public func press() {
    switch state {
    case .listening:
      if isHandsFree { end(.owner) }
    case .preparing, .finishing: return
    case .idle, .review, .speaking, .failed:
      guard sink != nil, !isInCall else { return }
      isHeld = true
      begin()
    }
  }

  public func release() {
    guard isHeld else { return }
    isHeld = false
    switch state {
    case .preparing where isLongPress:
      // It took too long to get ready, and nothing of it was heard.
      close(.failed(.noSpeech))
    case .preparing: isHandsFree = true
    case .listening:
      if isLongPress { end(.owner) } else { isHandsFree = true }
    case .idle, .finishing, .review, .speaking, .failed: return
    }
  }

  /// A press and its release, for a menu, a key, an intent and VoiceOver.
  public func toggle() {
    press()
    release()
  }

  public func cancel() {
    if isLeaving { return keepHere() }
    guard state.isHearing else { return stopSpeaking() }
    close(.idle)
    sink?.drop()
  }

  // MARK: Listening

  private func begin() {
    isLeaving = false
    isSilenced = false
    silenceSpeech()
    endTurn()
    (note, question) = (nil, downloadGoesOn ? question : nil)
    (heard, isLongPress, isHandsFree) = (.nothing, false, false)
    sink?.begin()
    state = .preparing
    let turn = turn
    after(Self.tap) { $0.isLongPress = true }
    works.append(Task { await self.prepare(turn) })
  }

  private func prepare(_ turn: Int) async {
    switch microphone.permission {
    case .denied: return refuse(turn, .failed(.microphoneDenied))
    case .notAsked: return refuse(turn, .idle, asking: .microphone)
    case .granted: break
    }
    let locale = settings.locale
    let availability = await input.availability(for: locale)
    guard turn == self.turn else { return }
    switch availability {
    case .ready: break
    case .needsDownload(let bytes):
      return refuse(turn, .idle, asking: .download(bytes: bytes))
    case .downloading:
      return refuse(turn, .idle, asking: downloadGoesOn ? question : .downloading(nil))
    case .unsupportedLocale: return refuse(turn, .failed(.languageUnsupported))
    case .unsupportedDevice: return refuse(turn, .failed(.modelMissing))
    case .microphoneDenied: return refuse(turn, .failed(.microphoneDenied))
    }
    await closing?.value
    guard turn == self.turn else { return }
    let opening = Task { [input, audio] in
      try await audio.beginListening()
      return try await input.start(locale: locale)
    }
    self.opening = opening
    do {
      let updates = try await opening.value
      // Whoever ended the turn meanwhile lets go of the microphone too.
      guard turn == self.turn else { return }
      state = .listening
      after(Self.longestTurn) { $0.end(.tooLong) }
      waitForWords()
      for try await update in updates { take(update, turn) }
      // The words end by themselves only when nobody ended the turn.
      if turn == self.turn, state == .listening { interrupt() }
    } catch {
      guard turn == self.turn else { return }
      if state == .listening { interrupt() } else { close(.failed(.audioUnavailable)) }
    }
  }

  private func refuse(_ turn: Int, _ state: TalkState, asking question: TalkQuestion? = nil) {
    guard turn == self.turn else { return }
    endTurn()
    (self.state, isHeld) = (state, false)
    self.question = question
  }

  private func take(_ update: TranscriptUpdate, _ turn: Int) {
    guard turn == self.turn, state == .listening || state == .finishing, update != heard else {
      return
    }
    let isMore = update.stable != heard.stable
    heard = update
    // Only what is certain is written down, so that a lock or a crash takes no more than the last words.
    if isMore { sink?.hold(update.stable) }
    if state == .listening { waitForWords() }
  }

  private func waitForWords() {
    silence?.cancel()
    silence = after(Self.longestSilence) { $0.end(.silence) }
  }

  /// Who ended the turn.
  private enum End { case owner, silence, tooLong }

  private func end(_ by: End) {
    guard state == .listening else { return }
    state = .finishing
    isHandsFree = false
    silence?.cancel()
    let turn = turn
    after(Self.longestFinish) { $0.settle(turn, by, $0.heard.stable) }
    works.append(
      Task { [input] in
        let words = try? await input.finish()
        self.settle(turn, by, words ?? self.heard.stable)
      })
  }

  /// The turn is over and these are its words.
  private func settle(_ turn: Int, _ by: End, _ words: String) {
    guard turn == self.turn, state == .finishing, let sink else { return }
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else {
      close(.failed(.noSpeech))
      return sink.drop()
    }
    // A turn that ended by itself may be half a sentence, so nothing comes of it but words in the field.
    if by == .owner {
      if StopWord.stops(words, sink.work) {
        close(.idle)
        sink.drop()
        Task {
          do { try await sink.stop(words) } catch { self.note = .notStopped }
        }
        return
      }
      if sink.wasEmpty, sink.took(setting: words) {
        close(.idle)
        return sink.drop()
      }
    }
    sink.review(words)
    switch by {
    case .owner:
      close(.review(words))
      if settings.values.sendOnRelease, sink.wasEmpty { leaveSoon() }
    case .silence:
      close(.review(words))
      note = .fellSilent
    case .tooLong: close(.failed(.tooLong))
    }
  }

  private func leaveSoon() {
    isLeaving = true
    after(Self.undo) { talk in
      guard talk.isLeaving, let sink = talk.sink else { return }
      (talk.isLeaving, talk.state) = (false, .idle)
      Task { await sink.submit() }
    }
  }

  /// The words stay in the field, and the owner sends them or not.
  public func keepHere() {
    isLeaving = false
    endTurn()
  }

  /// The words were sent or taken away by hand.
  public func reviewed() {
    if case .review = state { (isLeaving, state) = (false, .idle) }
    if case .failed = state { state = .idle }
    note = nil
  }

  /// Something took the microphone. What is certain stays, and nothing goes by itself.
  private func interrupt() {
    guard state.isHearing else { return }
    close(.failed(.interrupted))
    let words = heard.stable.trimmingCharacters(in: .whitespacesAndNewlines)
    if words.isEmpty { sink?.drop() } else { sink?.review(words) }
  }

  /// The app is locked, leaves the screen or shows another talk. Nothing starts again by itself.
  public func leave() {
    if isLeaving { keepHere() }
    interrupt()
    stopSpeaking()
    isSilenced = true
  }

  /// Ends the turn and lets go of the microphone.
  private func close(_ state: TalkState) {
    let wasHearing = self.state.isHearing
    endTurn()
    (self.state, isHeld, isHandsFree) = (state, false, false)
    guard wasHearing else { return }
    closing = Task { [input, audio, closing, opening] in
      await input.cancel()
      if let opening, (try? await opening.value) != nil { await input.cancel() }
      await closing?.value
      await audio.endListening()
    }
    opening = nil
  }

  private func endTurn() {
    turn += 1
    for work in works { work.cancel() }
    works = []
    silence?.cancel()
    silence = nil
  }

  @discardableResult
  private func after(_ time: Duration, _ act: @escaping @MainActor (Talk) -> Void) -> Task<
    Void, Never
  > {
    let (turn, clock) = (turn, clock)
    let task = Task { [weak self] in
      guard (try? await clock.sleep(for: time)) != nil, !Task.isCancelled, let self,
        turn == self.turn
      else { return }
      act(self)
    }
    works.append(task)
    return task
  }

  // MARK: What has to be settled first

  /// The owner read why, and the system asks now.
  public func allowMicrophone() async {
    guard question == .microphone else { return }
    question = nil
    if await microphone.ask() {
      guard state == .idle, sink != nil else { return }
      // They meant to speak, and need not press again.
      toggle()
    } else {
      state = .failed(.microphoneDenied)
    }
  }

  public func startDownload() {
    guard case .download = question else { return }
    question = .downloading(0)
    let progress = input.installAssets(for: settings.locale)
    download = Task {
      do {
        for try await part in progress { question = .downloading(part) }
        guard !Task.isCancelled else { return }
        (question, note) = (nil, .downloaded)
      } catch {
        guard !Task.isCancelled else { return }
        (question, note) = (nil, .downloadFailed)
      }
      download = nil
    }
  }

  public func dropQuestion() {
    download?.cancel()
    (download, question) = (nil, nil)
  }

  private var downloadGoesOn: Bool { download != nil }

  // MARK: Reading aloud

  public func lookAround() { if way != audio.way { way = audio.way } }

  /// Only the owner hears it, as the system knows or as they have said of this very device.
  private var isPrivate: Bool {
    switch audio.way {
    case .headphones: true
    case .unsure(let device): settings.values.wears(device) == true
    case .open: false
    }
  }

  /// A reply would be read here if only the owner had said whether they wear this.
  public var unsaid: SoundDevice? {
    guard settings.values.speakReplies == .headphones, case .unsure(let device) = way,
      settings.values.wears(device) == nil
    else { return nil }
    return device
  }

  /// Whether a sentence may be heard now. What may be a loudspeaker counts as one.
  public var mayRead: Bool {
    guard !isSilenced, !state.isHearing, !isLeaving, !isInCall else { return false }
    return switch settings.values.speakReplies {
    case .off: false
    case .headphones: isPrivate
    case .always: true
    }
  }

  public func read(_ sentences: [SpokenText]) {
    guard mayRead, !sentences.isEmpty else { return }
    waiting += sentences
    guard speaker == nil else { return }
    spokeOver = audio.way
    speaker = Task { await self.speak() }
  }

  /// One sample of a voice, which the owner asked for by hand. It is heard wherever sound comes out.
  public func sample(_ sentence: SpokenText) {
    guard !state.isHearing, !isInCall else { return }
    silenceSpeech()
    sampling = sentence.voice
    speaker = Task { [output, audio, closing] in
      await closing?.value
      await audio.beginSpeaking()
      if !Task.isCancelled {
        do { try await output.speak(sentence) } catch { self.note = .noVoice }
      }
      guard !Task.isCancelled else { return }
      (self.sampling, self.speaker) = (nil, nil)
      self.endSpeaking()
      let missed = self.waiting
      self.waiting = []
      self.read(missed)
    }
  }

  private func speak() async {
    await closing?.value
    guard !Task.isCancelled else { return }
    await audio.beginSpeaking()
    while !Task.isCancelled, !waiting.isEmpty {
      guard mayRead else { break }
      let next = waiting.removeFirst()
      state = .speaking(messageId: next.messageId)
      do { try await output.speak(next) } catch {
        guard !Task.isCancelled else { return }
        (note, isSilenced) = (.noVoice, true)
      }
    }
    guard !Task.isCancelled else { return }
    (waiting, speaker) = ([], nil)
    if state.isSpeaking { state = .idle }
    endSpeaking()
  }

  /// The run goes on. The rest of its reply stays on the screen.
  public func stopSpeaking() {
    guard speaker != nil else { return }
    if sampling == nil { isSilenced = true }
    silenceSpeech()
    if state.isSpeaking { state = .idle }
  }

  private func silenceSpeech() {
    guard let speaker else { return }
    speaker.cancel()
    (self.speaker, sampling, waiting) = (nil, nil, [])
    endSpeaking()
  }

  /// The voice stops at once. What comes after waits until the sound is given back.
  private func endSpeaking() {
    closing = Task { [output, audio, closing] in
      await output.stopNow()
      await closing?.value
      await audio.endSpeaking()
    }
  }

  // MARK: What happens around

  private func take(_ event: AudioEvent) {
    switch event {
    case .interrupted, .inputLost:
      if isLeaving { keepHere() }
      interrupt()
      if event == .interrupted { stopSpeaking() }
    case .leftFront:
      if isLeaving { keepHere() }
      interrupt()
    case .routeChanged:
      // It never moves over to the loudspeaker, also when replies may be heard there.
      lookAround()
      if state.isSpeaking, spokeOver != .open, spokeOver != way, !isPrivate { stopSpeaking() }
    case .inputChanged: break
    case .callChanged:
      isInCall = audio.isInCall
      if isInCall {
        if isLeaving { keepHere() }
        interrupt()
        stopSpeaking()
      }
    }
  }
}

/// A whole message that is one of the words that stop a run, in any capitals and with any full stop.
public enum StopWord {
  /// These stop also a run that has asked something. The softer ones are then the answer.
  private static let hard: Set<String> = ["stop", "cancel"]

  public static func stops(_ words: String, _ work: TurnWork) -> Bool {
    let words = Said.plain(words)
    return switch work {
    case .nothing: false
    case .atWork: stopWords.contains(words)
    case .asking: hard.contains(words)
    }
  }
}

public enum Said {
  /// In lower case and without punctuation, as `daemon/src/engine/stop-words.ts` reads a message.
  public static func plain(_ words: String) -> String {
    words.lowercased().filter { !$0.isPunctuation && !$0.isSymbol }
      .split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }
}
