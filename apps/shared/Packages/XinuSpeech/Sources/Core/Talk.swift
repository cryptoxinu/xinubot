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
  /// The same for those who take the microphone and cannot look here.
  @ObservationIgnored private var wish = TalkWish()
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
  /// What the owner wanted when they were asked for the microphone. Nil: to dictate.
  @ObservationIgnored private var wanted: (() -> Void)?

  @ObservationIgnored private var waiting: [SpokenText] = []
  @ObservationIgnored private var speaker: Task<Void, Never>?
  /// Taking the loudspeaker. Whoever gives it back waits for that first.
  @ObservationIgnored private var starting: Task<Void, Never>?
  /// Where the reply began to come out.
  @ObservationIgnored private var spokeOver: String?
  /// The voice that is heard as a sample.
  public private(set) var sampling: String?
  /// The owner ended it, the sound went elsewhere, or the app was away. The rest of this reply is not read either.
  public private(set) var isSilenced = false
  /// It fell silent because the sound went elsewhere.
  public private(set) var isCutOff = false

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
    settings.changed = { [weak self] in self?.heed() }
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
    (self.sink, isSilenced, isCutOff) = (sink, false, false)
    (state, note, question) = (.idle, nil, downloadGoesOn ? question : nil)
  }

  // MARK: The button

  public func press() {
    switch state {
    case .listening:
      if isHandsFree { end(.owner) }
    // The first tap is over, and this one takes it back.
    case .preparing: if isHandsFree { cancel() }
    case .finishing: return
    case .idle, .review, .speaking, .failed:
      guard sink != nil, !isInCall, !audio.isAway else { return }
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

  /// The owner goes on by hand: what was said until now is over and goes into the field.
  public func finish() {
    switch state {
    case .preparing: cancel()
    case .listening: end(.owner)
    case .idle, .finishing, .review, .speaking, .failed: return
    }
  }

  /// Whether `cancel` has something to end.
  public var canTakeBack: Bool { isLeaving || state.isHearing || state.isSpeaking }

  public func cancel() {
    if isLeaving { return keepHere() }
    guard state.isHearing else { return stopSpeaking() }
    close(.idle)
    sink?.drop()
  }

  // MARK: Listening

  private func begin() {
    // What was about to go is not sent beside the new words, and not lost.
    keepHere()
    (isSilenced, isCutOff) = (false, false)
    silenceSpeech()
    endTurn()
    wish = TalkWish()
    (note, question) = (nil, downloadGoesOn ? question : nil)
    (heard, isLongPress, isHandsFree) = (.nothing, false, false)
    sink?.begin()
    (state, wanted) = (.preparing, nil)
    let (turn, wish) = (turn, wish)
    after(Self.tap) { $0.isLongPress = true }
    works.append(Task { await self.prepare(turn, wish) })
  }

  /// Whether somebody can listen here now. If not, it says over the field what is missing, or asks for it.
  private func isReady(_ turn: Int) async -> Bool {
    func refuse(_ state: TalkState, asking question: TalkQuestion? = nil) -> Bool {
      self.refuse(turn, state, asking: question)
      return false
    }
    switch microphone.permission {
    case .denied: return refuse(.failed(.microphoneDenied))
    case .notAsked: return refuse(.idle, asking: .microphone)
    case .granted: break
    }
    let availability = await input.availability(for: settings.locale)
    guard turn == self.turn else { return false }
    switch availability {
    case .ready: break
    case .needsDownload(let bytes): return refuse(.idle, asking: .download(bytes: bytes))
    case .downloading:
      return refuse(.idle, asking: downloadGoesOn ? question : .downloading(nil))
    case .unsupportedLocale: return refuse(.failed(.languageUnsupported))
    case .unsupportedDevice: return refuse(.failed(.modelMissing))
    case .microphoneDenied: return refuse(.failed(.microphoneDenied))
    }
    await closing?.value
    return turn == self.turn
  }

  /// Gives microphone and loudspeaker to a live talk, once nothing is missing for it. `again` begins it anew when the owner
  /// has allowed the microphone.
  func givesWay(again: @escaping () -> Void) async -> Bool {
    leave()
    (state, note, question) = (.idle, nil, downloadGoesOn ? question : nil)
    wanted = again
    let isFree = await isReady(turn)
    if isFree { wanted = nil }
    return isFree
  }

  private func prepare(_ turn: Int, _ wish: TalkWish) async {
    let locale = settings.locale
    guard await isReady(turn) else { return }
    let opening = Task { [input, audio] in
      try await audio.beginListening()
      guard wish.isWanted else { throw CancellationError() }
      return try await input.start(locale: locale, for: wish)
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
    if isMore { sink?.keep(update.stable) }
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
    after(Self.longestFinish) { $0.settle(turn, by, nil) }
    works.append(
      Task { [input] in
        let words = try? await input.finish()
        self.settle(turn, by, words)
      })
  }

  /// The turn is over and these are its words. Nil when the last of them never became certain: "Stop" may then be the
  /// beginning of "Stop at the bakery", so it stops, sets and sends nothing.
  private func settle(_ turn: Int, _ by: End, _ words: String?) {
    guard turn == self.turn, state == .finishing, let sink else { return }
    guard let words = words?.trimmingCharacters(in: .whitespacesAndNewlines) else {
      return giveUp(.unfinished)
    }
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
          do { try await sink.stop(words, heard: .button) } catch { self.note = .notStopped }
        }
        return
      }
      if sink.isUntouched, sink.took(setting: words) {
        close(.idle)
        return sink.drop()
      }
      if settings.values.sendOnRelease, sink.isUntouched {
        close(.review(words))
        sink.keep(words)
        return leaveSoon(words)
      }
    }
    sink.write(words)
    switch by {
    case .owner: close(.review(words))
    case .silence:
      close(.review(words))
      note = .fellSilent
    case .tooLong: close(.failed(.tooLong))
    }
  }

  private func leaveSoon(_ words: String) {
    isLeaving = true
    after(Self.undo) { talk in
      guard talk.isLeaving, let sink = talk.sink else { return }
      guard sink.isUntouched else { return talk.keepHere() }
      (talk.isLeaving, talk.state) = (false, .idle)
      Task { if await !sink.send(words, heard: .button) { sink.write(words) } }
    }
  }

  /// The words go into the field, and the owner sends them or not.
  public func keepHere() {
    guard isLeaving, case .review(let words) = state else { return }
    isLeaving = false
    endTurn()
    sink?.write(words)
  }

  /// Something came into the field. What was about to go by itself waits there for the owner too.
  public func touched() { if isLeaving, sink?.isUntouched == false { keepHere() } }

  /// The words were sent or taken away by hand.
  public func reviewed() {
    guard !isLeaving else { return touched() }
    if case .review = state { state = .idle }
    if case .failed = state { state = .idle }
    note = nil
  }

  /// Something took the microphone. What is certain stays, and nothing goes by itself.
  private func interrupt() {
    guard state.isHearing else { return }
    giveUp(.interrupted)
  }

  /// The words that are certain go into the field, and nothing else comes of them.
  private func giveUp(_ failure: TalkFailure) {
    let words = heard.stable.trimmingCharacters(in: .whitespacesAndNewlines)
    close(.failed(words.isEmpty && failure == .unfinished ? .noSpeech : failure))
    if words.isEmpty { sink?.drop() } else { sink?.write(words) }
  }

  /// The app is locked, leaves the screen or shows another talk. Nothing starts again by itself.
  public func leave() {
    keepHere()
    interrupt()
    // Whoever still waits for the owner's yes to the microphone finds another turn.
    endTurn()
    fallSilent()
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
    wish.end()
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
    let (turn, sink) = (turn, sink)
    let isAllowed = await microphone.ask()
    guard sink != nil, sink === self.sink, state == .idle else { return }
    guard isAllowed else {
      state = .failed(.microphoneDenied)
      return
    }
    // They meant to speak, and need not press again, unless they have gone elsewhere meanwhile.
    guard turn == self.turn, !audio.isAway else {
      note = .allowed
      return
    }
    if let wanted { wanted() } else { toggle() }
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
    !isSilenced && !state.isHearing && !isLeaving && !isInCall && !audio.isAway && isAllowed
  }

  private var isAllowed: Bool {
    switch settings.values.speakReplies {
    case .off: false
    case .headphones: isPrivate
    case .always: true
    }
  }

  private func heed() { if speaker != nil, sampling == nil, !isAllowed { fallSilent() } }

  public func read(_ sentences: [SpokenText]) {
    guard mayRead, !sentences.isEmpty else { return }
    waiting += sentences
    guard speaker == nil else { return }
    speaker = Task { await self.speak() }
  }

  /// One sample of a voice, which the owner asked for by hand. It is heard wherever sound comes out.
  public func sample(_ sentence: SpokenText) {
    guard !state.isHearing, !isInCall, !audio.isAway else { return }
    silenceSpeech()
    sampling = sentence.voice
    speaker = Task { [output] in
      await self.start()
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

  /// Taking the sound can move it, so only after that it is known where it comes out.
  private func start() async {
    await closing?.value
    guard !Task.isCancelled else { return }
    let starting = Task { [audio] in await audio.beginSpeaking() }
    self.starting = starting
    await starting.value
    if !Task.isCancelled { spokeOver = audio.route }
  }

  private func speak() async {
    await start()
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
    if sampling == nil { fallSilent() } else { silenceSpeech() }
  }

  /// Also when the reply is still on its way, or between two of its sentences.
  private func fallSilent() {
    isSilenced = true
    silenceSpeech()
    if state.isSpeaking { state = .idle }
  }

  private func silenceSpeech() {
    guard let speaker else { return }
    speaker.cancel()
    (self.speaker, sampling, waiting, spokeOver) = (nil, nil, [], nil)
    endSpeaking()
  }

  /// The voice stops at once. What comes after waits until the sound is given back.
  private func endSpeaking() {
    closing = Task { [output, audio, closing, starting] in
      await output.stopNow()
      await closing?.value
      await starting?.value
      await audio.endSpeaking()
    }
  }

  // MARK: What happens around

  private func take(_ event: AudioEvent) {
    switch event {
    case .interrupted, .away: leave()
    case .inputLost:
      keepHere()
      interrupt()
    case .routeChanged:
      // First it is quiet, wherever the sound went. Then it is asked who hears it there.
      if let spokeOver, speaker != nil, spokeOver != audio.route {
        if sampling == nil { isCutOff = true }
        stopSpeaking()
      }
      lookAround()
    case .inputChanged: break
    case .callChanged:
      isInCall = audio.isInCall
      if isInCall { leave() }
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
