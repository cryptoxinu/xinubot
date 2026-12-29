import Foundation
import Observation
import XinuProtocol

/// A talk by voice that goes on until the owner ends it: they speak freely, the bot answers aloud, and whoever speaks
/// silences the bot. What they say goes the way of every spoken message, so its work goes on when this is over.
@MainActor @Observable
public final class LiveTalk {
  public enum State: Sendable, Equatable {
    case off
    case opening
    /// The owner's turn.
    case listening
    /// The bot is at work. Whatever the owner says goes to it at once.
    case thinking
    case speaking(messageId: String)
    /// The microphone is off, and the last words are still being written down.
    case ending
    case held(Hold)
    case failed(TalkFailure)
  }

  /// Why nobody listens and nobody speaks for a while.
  public enum Hold: Sendable, Equatable {
    case byOwner
    /// A page lies over the talk. It goes on when that is gone.
    case covered
    case inCall
    /// Another app took the sound.
    case interrupted
  }

  public enum Note: Sendable, Equatable {
    case noConnection
    /// It could not be sent, and stands in the field.
    case inField
    case notStopped
    case noVoice
    case fellSilent
    /// The headphones went away in the middle of an answer.
    case outLoud
  }

  /// After so long without a word the owner is done with their sentence.
  public nonisolated static let pause: Duration = .milliseconds(700)
  /// So long the last words may take until they are certain.
  public nonisolated static let longestSettle: Duration = .seconds(4)
  /// The same when a call or a lock ended it: whoever wants the microphone next waits for that.
  public nonisolated static let shortSettle: Duration = .seconds(2)
  /// The same while a voice or a noise goes on that brings no word.
  public nonisolated static let loudPause: Duration = .seconds(2)
  /// The bot waits so long for a word after it heard a voice. Then it was a cough, or its own echo.
  public nonisolated static let doubt: Duration = .milliseconds(600)
  /// After so long without a word of the answer the owner hears that it is on its way, and later that it goes on.
  public nonisolated static let patience: Duration = .seconds(4)
  public nonisolated static let longWork: Duration = .seconds(45)
  /// Nobody said anything for so long, neither the owner nor the bot. Its work goes on.
  public nonisolated static let longestSilence: Duration = .seconds(180)
  /// A line that is gone for a moment is not worth a word.
  public nonisolated static let shortGap: Duration = .seconds(3)
  /// So often a bot that falls silent for nothing does it at the first sound. After that it takes a word.
  private static let falseAlarms = 2

  private var recovery: SpeechRetry?
  public private(set) var isRecovering = false
  public var canRecover: Bool { recovery != nil }

  /// Only the field gets recovered words. The owner decides what to do with them.
  public func recoverWords() async {
    guard let recovery, let sink, !isRecovering else { return }
    isRecovering = true
    defer { isRecovering = false }
    guard let words = await recovery(), self.sink === sink, self.recovery != nil,
      Self.hasWord(words)
    else { return }
    self.recovery = nil
    sink.write(words)
    note = .inField
  }

  private var stopTarget: String?
  public var offersStop: Bool {
    guard let stopTarget, let sink else { return false }
    return sink.work != .nothing && sink.workId == stopTarget
  }

  /// The button belongs to the work that was there when the word was heard.
  public func stopWork() async {
    guard offersStop, let sink else { return }
    stopTarget = nil
    do { try await sink.stop("Stop", heard: .button) } catch { note = .notStopped }
  }

  public private(set) var state: State = .off
  public private(set) var note: Note?
  /// What the owner is saying now. It becomes a message when they pause.
  public private(set) var said = ""
  /// What they said last, until it stands in the talk as a message.
  public private(set) var sending = ""
  /// From the end of the owner's last sentence to the first word of the answer.
  public private(set) var firstWord: Duration?

  /// Somebody listens or speaks, or will again.
  public var isOn: Bool {
    switch state {
    case .off, .failed: false
    default: true
    }
  }
  public var isHearing: Bool {
    switch state {
    case .listening, .thinking, .speaking: true
    default: false
    }
  }
  public var isSpeaking: Bool { if case .speaking = state { true } else { false } }
  public var canGoOn: Bool { if case .held = state { true } else { false } }

  private let input: any SpeechInput
  private let output: any SpeechOutput
  private let audio: any AudioSessionController
  private let talk: Talk
  private let settings: TalkSettings
  private let clock: any Clock<Duration>
  /// What the app says by itself, with the voice of the bot of this talk.
  private let lines: LiveLines
  @ObservationIgnored private weak var sink: (any TurnSink)?
  @ObservationIgnored private var speaks: (String) -> SpokenText? = { _ in nil }

  /// What belongs to an earlier session finds another number here.
  @ObservationIgnored private var session = 0
  @ObservationIgnored private var wish = TalkWish()
  @ObservationIgnored private var works: [Task<Void, Never>] = []
  /// Taking microphone and loudspeaker. Whoever gives them back waits for that first.
  @ObservationIgnored private var opening:
    Task<AsyncThrowingStream<TranscriptUpdate, any Error>, any Error>?
  @ObservationIgnored private var closing: Task<Void, Never>?

  @ObservationIgnored private var heard = TranscriptUpdate.nothing
  /// So many letters of what is certain belong to sentences that are over.
  @ObservationIgnored private var over = 0
  /// Words that went before the analyser was certain of them. It says them once more, perhaps in another way.
  @ObservationIgnored private var earlyUntil: Int?
  @ObservationIgnored private var early: [String] = []
  /// Others could be heard while this sentence was said.
  @ObservationIgnored private var isOpen = false
  @ObservationIgnored private var isVoiceOn = false
  /// Somebody began to speak while nothing sounded, so it was not the bot.
  @ObservationIgnored private var hasSpoken = false
  /// The last words are being made certain, or an echo is being taken away.
  @ObservationIgnored private var isSettling = false
  @ObservationIgnored private var settling: Task<Void, Never>?
  @ObservationIgnored private var pausing: Task<Void, Never>?
  @ObservationIgnored private var silence: Task<Void, Never>?
  @ObservationIgnored private var waits: [Task<Void, Never>] = []

  @ObservationIgnored private var waiting: [SpokenText] = []
  /// What sounds now, and what was said just before it. It is still heard for a moment when it is over.
  @ObservationIgnored private var spoken: [SpokenText] = []
  @ObservationIgnored private var speaker: Task<Void, Never>?
  /// The voice is being stopped. The next sentence waits for it.
  @ObservationIgnored private var quieting: Task<Void, Never>?
  @ObservationIgnored private var isPaused = false
  @ObservationIgnored private var alarms = 0
  @ObservationIgnored private var doubting: Task<Void, Never>?
  /// The rest of this answer is not read: the owner spoke over it.
  @ObservationIgnored private var isCutIn = false
  /// What the owner asked last is still being answered, also between two sentences.
  @ObservationIgnored private var isAnswering = false
  @ObservationIgnored private var way: SoundWay = .open
  /// How long ago the owner said their last word.
  @ObservationIgnored private var sinceWord: (() -> Duration)?
  @ObservationIgnored private var isLive = true
  /// Said before this began, right after the name of the bot. They go as soon as somebody listens for the answer.
  @ObservationIgnored private var first = ""
  /// The owner has sent something and has heard nothing of the answer yet.
  @ObservationIgnored private var isAwaited = false
  @ObservationIgnored private var breaks = 0

  public init(
    input: any SpeechInput, output: any SpeechOutput, audio: any AudioSessionController,
    talk: Talk, settings: TalkSettings, lines: LiveLines = LiveLines(),
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.input = input
    self.output = output
    self.audio = audio
    self.talk = talk
    self.settings = settings
    self.lines = lines
    self.clock = clock
  }

  /// Runs for as long as the app has a talk on screen.
  public func follow() async { for await event in audio.events { take(event) } }

  // MARK: Beginning and ending

  /// `speaks` gives a sentence of the app the voice of the bot. `words` were said before this began.
  public func begin(
    with sink: any TurnSink, saying words: String = "", speaks: @escaping (String) -> SpokenText?
  ) {
    guard !isHearing, state != .opening, state != .ending, !audio.isInCall, !audio.isShut else {
      if !words.isEmpty { sink.write(words) }
      return
    }
    (stopTarget, recovery) = (nil, nil)
    (self.sink, self.speaks, note, first) = (sink, speaks, nil, words)
    open()
  }

  /// After a hold of any kind.
  public func goOn() {
    guard canGoOn, sink != nil, !audio.isInCall, !audio.isShut else { return }
    note = isLive ? nil : .noConnection
    open()
  }

  /// The owner is done. What they were saying is sent, for they ended it themselves.
  public func end() {
    guard isOn else {
      state = .off
      return
    }
    guard state != .ending else { return }
    guard isHearing, let sink else { return close(.off) }
    let (session, isEcho) = (session, echo())
    silenceReply()
    pausing?.cancel()
    stir()
    isOpen = isOpen || !isWorn
    state = .ending
    works.append(
      Task {
        var all = await self.finished(within: Self.longestSettle)
        let last = await self.input.latest
        guard session == self.session else { return }
        if let until = self.earlyUntil, let span = last.span, span.lowerBound < until { all = nil }
        let words = (all.map { Self.rest(of: $0, self.over, self.early) } ?? self.unsent)
          .trimmingCharacters(in: .whitespacesAndNewlines)
        self.said = ""
        if Self.hasWord(words), !isEcho(words) { await self.deliver(words, to: sink) }
        self.close(.off)
      })
  }

  /// Lets go of the microphone and gives all that was heard since it is on. Nil: the analyser did not get to the end in time.
  private func finished(within limit: Duration) async -> String? {
    let (answers, answer) = AsyncStream<String?>.makeStream()
    let work = Task { [input] in
      answer.yield(try? await input.finish())
      answer.finish()
    }
    let late = Task { [clock] in
      try? await clock.sleep(for: limit)
      answer.finish()
    }
    var all: String?
    for await words in answers { all = words }
    work.cancel()
    late.cancel()
    return all
  }

  /// Whether words are only what the bot was saying until now.
  private func echo() -> (String) -> Bool {
    let (spoken, isQuiet) = (spoken.map(\.text), said.isEmpty && !hasSpoken)
    return { isQuiet && OwnVoice.isOwn($0, of: spoken) }
  }

  public func hold(_ why: Hold) {
    guard isOn, state != .ending else { return }
    // A page over the talk is no reason to go on by itself after the owner has paused it.
    if case .held(let before) = state, before != .covered { return }
    interrupt()
    close(.held(why))
  }

  /// The page is gone.
  public func uncover() { if state == .held(.covered) { goOn() } }

  /// The owner writes: what was said about the last talk by voice has been read.
  public func touched() {
    guard !isOn else { return }
    (state, note) = (.off, nil)
  }

  /// The talk is not on the screen any more, or the device is locked. Nothing begins again by itself.
  public func leave() {
    // Whoever has ended it has sent the last words with that.
    guard isOn, state != .ending else { return }
    interrupt()
    close(.off)
    (sink, recovery) = (nil, nil)
  }

  /// What was being said goes into the field, and the owner sends it or not.
  private func interrupt() {
    let words = said.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { return }
    sink?.write(words)
    note = .inField
  }

  private func open() {
    session += 1
    let (session, before) = (session, closing)
    wish = TalkWish()
    state = .opening
    earlyUntil = nil
    (heard, over, early, said, isSettling) = (.nothing, 0, [], "", false)
    (isVoiceOn, hasSpoken, sinceWord, isOpen) = (false, false, nil, false)
    (isCutIn, isAnswering, isPaused, alarms, isAwaited) = (false, false, false, 0, false)
    works.append(
      Task {
        await before?.value
        await self.listen(session)
      })
  }

  private func listen(_ session: Int) async {
    // Whatever is missing stands over the field then, and this begins anew with the answer.
    let isFree = await talk.givesWay { [weak self] in
      if let self, let sink = self.sink { self.begin(with: sink, speaks: self.speaks) }
    }
    guard session == self.session else { return }
    guard isFree else { return close(.off) }
    let (locale, wish) = (settings.locale, wish)
    let opening = Task { [input, audio] in
      try await audio.beginCall(speaks: true)
      guard wish.isWanted else { throw CancellationError() }
      return try await input.start(locale: locale, for: wish)
    }
    self.opening = opening
    do {
      let updates = try await opening.value
      guard session == self.session else { return }
      way = audio.way
      sink?.begin()
      works.append(Task { for await isOn in self.input.voice { self.take(voice: isOn, session) } })
      state = .listening
      rest()
      if !first.isEmpty {
        let words = first
        first = ""
        // Nobody has tapped here: a name was said, and nobody can say by whom.
        works.append(Task { await self.deliver(words, as: .name) })
      }
      if !isLive {
        note = .noConnection
        sayOwn(lines.noConnection)
      }
      for try await update in updates { take(update, session) }
      guard session == self.session, isHearing else { return }
      again()
    } catch {
      guard session == self.session, state != .ending else { return }
      if isHearing { again() } else { close(.failed(.audioUnavailable)) }
    }
  }

  /// The analyser gave up by itself. Once in a while that is worth another try, and what was said is not lost.
  private func again() {
    interrupt()
    breaks += 1
    guard breaks <= 2 else { return close(.failed(.interrupted)) }
    let note = note
    close(.held(.interrupted), isDone: true)
    open()
    self.note = note
  }

  /// `isDone`: nothing more comes of the words that were said.
  private func close(_ state: State, isDone: Bool = false) {
    let wasOpen = self.state == .opening || self.state == .ending || isHearing
    // What was said a moment ago is not written down yet, and nobody says it again.
    let isLate = isHearing && !isDone
    let (written, isEcho) = (Self.words(said), echo())
    let boundary = earlyUntil
    let canKeepSound = written.isEmpty && early.isEmpty && boundary == nil
    let since: (String) -> String = { [over, early] in Self.rest(of: $0, over, early + written) }
    let sink = sink
    session += 1
    let session = session
    if !first.isEmpty {
      sink?.write(first)
      (first, note) = ("", .inField)
    }
    wish.end()
    silenceReply()
    for work in works + waits { work.cancel() }
    (works, waits) = ([], [])
    pausing?.cancel()
    stir()
    (self.state, said, heard, over, early) = (state, "", .nothing, 0, [])
    if !isOn { recovery = nil }
    if state == .off { breaks = 0 }
    guard wasOpen else { return }
    closing = Task { [input, output, audio, closing, opening] in
      await output.stopNow()
      if isLate {
        let all = await self.finished(within: Self.shortSettle)
        let last = await input.latest
        let isRevision = last.span.map { $0.lowerBound < (boundary ?? 0) } ?? false
        let text = all ?? (last.stable + last.tentative)
        let words = since(text).trimmingCharacters(in: .whitespacesAndNewlines)
        if !isRevision, Self.hasWord(words), !isEcho(words) {
          sink?.write(words)
          if session == self.session { self.note = .inField }
        } else if all == nil, canKeepSound, let retry = await input.interruptedSpeech(),
          self.sink === sink, self.isOn
        {
          self.recovery = retry
        }
      }
      await input.cancel()
      if let opening, (try? await opening.value) != nil { await input.cancel() }
      await closing?.value
      await audio.endCall()
    }
    opening = nil
  }

  // MARK: Hearing

  private func take(voice isOn: Bool, _ session: Int) {
    guard session == self.session, isHearing else { return }
    isVoiceOn = isOn
    if isOn && !isWorn { isOpen = true }
    if isOn, isPaused || !isSpeaking { hasSpoken = true }
    if isOn, isSpeaking, !isPaused, alarms < Self.falseAlarms { doubt() }
    if !said.isEmpty { waitForPause() }
  }

  private func take(_ update: TranscriptUpdate, _ session: Int) {
    guard session == self.session, isHearing || state == .ending, update != heard else { return }
    // Revisions can add words at either end. The recognizer's time span
    // tells us whether this sound already went as a message.
    if let until = earlyUntil, let span = update.span {
      if span.lowerBound < until {
        over = update.stable.count
        heard = TranscriptUpdate(stable: update.stable, tentative: "", span: span)
        earlyUntil = max(until, span.upperBound)
        return
      }
      earlyUntil = nil
    }
    let isMore = update.stable != heard.stable
    heard = update
    passEarly()
    guard isHearing, !isSettling else { return }
    let words = unsent
    guard Self.hasWord(words) else { return }
    if said.isEmpty, OwnVoice.isOwn(words, of: spoken.map(\.text)) {
      if isSpeaking { return isPaused ? () : doubt() }
      if !hasSpoken { return forgetEcho() }
    }
    if isSpeaking { cutIn() }
    says(words)
    if isMore { sink?.keep(Self.rest(of: update.stable, over, early)) }
  }

  /// What was heard since the last sentence that is over.
  private var unsent: String { Self.rest(of: heard.stable + heard.tentative, over, early) }

  private static func rest(of all: String, _ over: Int, _ early: [String]) -> String {
    let new = all.dropFirst(over)
    guard !early.isEmpty else { return String(new) }
    let parts = new.split(whereSeparator: \.isWhitespace)
    let again = SaidAgain(words(new), after: early)
    return parts.dropFirst(again.count).joined(separator: " ")
  }

  private static func words(_ text: some StringProtocol) -> [String] {
    text.split(whereSeparator: \.isWhitespace).map { Said.plain(String($0)) }
  }

  /// The analyser is certain now of words that went before it was: they are over, whatever has become of them.
  private func passEarly() {
    guard !early.isEmpty, heard.stable.count > over else { return }
    let parts = heard.stable.dropFirst(over).split(whereSeparator: \.isWhitespace)
    let again = SaidAgain(Self.words(heard.stable.dropFirst(over)), after: early)
    if again.count < parts.count {
      over = heard.stable.distance(
        from: heard.stable.startIndex, to: parts[again.count].startIndex)
      early = []
    } else {
      over = heard.stable.count
      early = heard.tentative.isEmpty ? [] : Array(early.dropFirst(again.passed))
    }
  }

  /// The full stop of a sentence that is over can come after it.
  private static func hasWord(_ text: String) -> Bool {
    text.contains { $0.isLetter || $0.isNumber }
  }

  private func says(_ words: String) {
    said = words
    isOpen = isOpen || !isWorn
    sinceWord = clock.stamp()
    waitForPause()
  }

  /// The sound waits until it is clear whether somebody speaks.
  private func doubt() {
    isPaused = true
    works.append(Task { [output] in await output.hold() })
    doubting?.cancel()
    doubting = after(Self.doubt) { live in
      guard live.isPaused, live.isSpeaking else { return }
      // Nothing sounds, and somebody speaks on: it is the owner.
      if live.isVoiceOn {
        live.cutIn()
        if Self.hasWord(live.unsent) { live.says(live.unsent) }
        return
      }
      live.isPaused = false
      live.alarms += 1
      live.forgetEcho()
      live.works.append(Task { await live.output.goOn() })
    }
  }

  /// Whoever speaks silences the bot, and the rest of that answer stays on the screen.
  private func cutIn() {
    silenceReply()
    isCutIn = true
    rest()
  }

  private func forgetEcho() {
    guard !isSettling, !unsent.isEmpty else { return }
    let session = session
    isSettling = true
    settling = Task {
      await self.makeCertain()
      guard session == self.session else { return }
      (self.isSettling, self.over) = (false, self.heard.stable.count)
      if Self.hasWord(self.unsent) { self.says(self.unsent) }
    }
  }

  /// What was said until now does not change any more, or the analyser took too long over it.
  private func makeCertain() async {
    let (ends, end) = AsyncStream<Void>.makeStream()
    let work = Task { [input] in
      await input.settle()
      end.finish()
    }
    let limit = after(Self.longestSettle) { _ in end.finish() }
    for await _ in ends {}
    work.cancel()
    limit.cancel()
    // The last words are on their way here.
    for _ in 0..<50 where !heard.tentative.isEmpty { await Task.yield() }
  }

  /// While it is loud around the owner nobody can tell when they pause, but the words end all the same.
  private func waitForPause() {
    stir()
    pausing?.cancel()
    let session = session
    pausing = after(isVoiceOn ? Self.loudPause : Self.pause) { live in
      live.settling = Task { await live.settle(session, isLast: false) }
    }
  }

  /// The sentence is over: its last words become certain, and it goes.
  private func settle(_ session: Int, isLast: Bool) async {
    guard session == self.session, !isSettling, !said.isEmpty else { return }
    let before = said
    isSettling = true
    await makeCertain()
    guard session == self.session else { return }
    isSettling = false
    let isMore = Said.plain(unsent) != Said.plain(before)
    // They went on meanwhile, and it is one sentence.
    if !isLast, isMore, isVoiceOn || !heard.tentative.isEmpty { return says(unsent) }
    let words = unsent.trimmingCharacters(in: .whitespacesAndNewlines)
    // What is still not certain goes all the same, and is not said twice when it changes later.
    over = heard.stable.count
    earlyUntil = heard.tentative.isEmpty ? nil : heard.span?.upperBound
    early = earlyUntil == nil ? Self.words(heard.tentative) : []
    said = ""
    guard Self.hasWord(words) else { return rest() }
    await deliver(words)
  }

  /// `heard`: how, when it was not by the open microphone of this talk.
  private func deliver(
    _ words: String, as heard: TextBlock.Heard? = nil, to sink: (any TurnSink)? = nil
  ) async {
    guard let sink = sink ?? self.sink else { return }
    let heard = heard ?? (isOpen ? .open : .worn)
    isOpen = false
    let isStop = stopWords.contains(Said.plain(words))
    if isStop, StopWord.stops(words, sink.work) {
      silenceReply()
      (isCutIn, isAwaited) = (true, false)
      sink.drop()
      if heard == .worn || heard == .button {
        stopTarget = nil
        do { try await sink.stop(words, heard: heard) } catch { note = .notStopped }
      } else {
        stopTarget = sink.workId
      }
      return rest()
    }
    // There was nothing to stop but the voice, and that is silent already.
    if isStop, isCutIn {
      sink.drop()
      return rest()
    }
    if sink.took(setting: words) {
      sink.drop()
      isCutIn = false
      return rest()
    }
    stopTarget = nil
    let asked = sinceWord
    (isCutIn, isAwaited, alarms) = (false, true, 0)
    sending = words
    stir()
    rest()
    let isSent = await sink.send(words, heard: heard)
    sending = ""
    guard isSent else {
      sink.write(words)
      (note, isAwaited) = (.inField, false)
      return rest()
    }
    (answered, isAnswering, breaks) = (asked, true, 0)
    if note != .noConnection { note = nil }
    waitForAnswer()
  }
  /// How long ago the question was asked that is being answered.
  @ObservationIgnored private var answered: (() -> Duration)?

  /// The way from the last word to the first one of the answer can be long, and silence sounds like a fault.
  private func waitForAnswer() {
    for wait in waits { wait.cancel() }
    waits = [
      after(Self.patience) { live in
        if live.isAwaited, live.isLive { live.sayOwn(live.lines.moment) }
      },
      after(Self.longWork) { live in
        if live.isAwaited, live.isLive { live.sayOwn(live.lines.goesOn) }
      },
    ]
  }

  // MARK: Answering

  /// What a bot has said, a sentence each, in its order.
  public func read(_ sentences: [SpokenText]) {
    guard isHearing, !isCutIn, !sentences.isEmpty else { return }
    if isAwaited {
      isAwaited = false
      for wait in waits { wait.cancel() }
      if let answered { firstWord = answered() }
      answered = nil
    }
    waiting += sentences
    speak()
  }

  /// The owner taps on what is being read: the rest of it stays on the screen.
  public func quiet() { if isHearing { cutIn() } }

  /// The answer was taken back and comes anew.
  public func takeBack() {
    guard isHearing, !isCutIn else { return }
    silenceReply()
    rest()
  }

  private func sayOwn(_ words: String) {
    guard !offersStop, isHearing, said.isEmpty, let line = speaks(words) else { return }
    waiting.append(line)
    speak()
  }

  private func speak() {
    // Whoever is in the middle of a sentence is let finish.
    guard speaker == nil, said.isEmpty, !waiting.isEmpty else { return }
    speaker = Task { [output, quieting] in
      await quieting?.value
      while !Task.isCancelled, !self.waiting.isEmpty, self.said.isEmpty {
        let next = self.waiting.removeFirst()
        self.spoken = Array((self.spoken + [next]).suffix(3))
        self.state = .speaking(messageId: next.messageId)
        self.stir()
        self.hasSpoken = false
        if let after = self.waiting.first { Task { await output.prepare(after) } }
        do { try await output.speak(next) } catch {
          guard !Task.isCancelled else { return }
          (self.note, self.waiting) = (.noVoice, [])
        }
      }
      guard !Task.isCancelled else { return }
      self.speaker = nil
      // Its last words are still on their way through the microphone.
      self.waits.append(
        self.after(Self.pause) { live in if live.speaker == nil { live.spoken = [] } })
      self.rest()
    }
  }

  private func silenceReply() {
    doubting?.cancel()
    (waiting, spoken, isPaused) = ([], [], false)
    guard let speaker else { return }
    speaker.cancel()
    self.speaker = nil
    quieting = Task { [output, quieting] in
      await quieting?.value
      await output.stopNow()
    }
  }

  /// Whose turn it is when nobody speaks.
  private func rest() {
    guard isHearing, speaker == nil else { return }
    if !waiting.isEmpty, said.isEmpty { return speak() }
    let work = sink?.work ?? .nothing
    let next: State = isAwaited || work == .atWork ? .thinking : .listening
    if state != next { state = next }
    // Also while an answer is awaited: whoever has gone away meanwhile is heard by nobody.
    guard said.isEmpty, silence == nil else { return }
    silence = after(Self.longestSilence) { live in
      live.close(.off)
      live.note = .fellSilent
    }
  }

  /// Somebody has spoken, the owner or the bot.
  private func stir() {
    silence?.cancel()
    silence = nil
  }

  /// The run began, asked something or ended. `isOver`: that of the owner's last message has ended.
  public func look(isOver: Bool) {
    guard isHearing else { return }
    if isOver { isAnswering = false }
    if !offersStop { stopTarget = nil }
    if isAwaited, isOver {
      isAwaited = false
      for wait in waits { wait.cancel() }
      if !isCutIn { sayOwn(lines.onScreen) }
    }
    if speaker == nil { rest() }
  }

  // MARK: What happens around

  public func link(isLive: Bool) {
    guard isLive != self.isLive else { return }
    self.isLive = isLive
    guard isOn else { return }
    if isLive {
      if note == .noConnection { note = nil }
      return
    }
    works.append(
      after(Self.shortGap) { live in
        guard !live.isLive else { return }
        live.note = .noConnection
        live.sayOwn(live.lines.noConnection)
      })
  }

  private func take(_ event: AudioEvent) {
    guard isOn, state != .ending else { return }
    switch event {
    case .away: if audio.isShut { leave() }
    case .interrupted: if isHearing || state == .opening { hold(.interrupted) }
    case .callChanged: if audio.isInCall { hold(.inCall) }
    case .inputLost:
      interrupt()
      close(.failed(.audioUnavailable))
    case .routeChanged: moved()
    case .inputChanged: break
    }
  }

  /// Other headphones, the car, or the loudspeaker. What was meant for the owner's ears alone is not finished in the room.
  private func moved() {
    let wasForEars = isForEars
    way = audio.way
    guard isHearing, wasForEars, !isForEars else { return }
    if isSpeaking || !waiting.isEmpty {
      cutIn()
      note = .outLoud
    } else if isAwaited || isAnswering {
      // Its next sentence would come out here.
      isCutIn = true
      for wait in waits { wait.cancel() }
      note = .outLoud
    }
  }

  /// Nobody else hears what comes out, as far as anybody can say.
  private var isForEars: Bool {
    switch way {
    case .headphones: true
    case .unsure(let device): settings.values.wears(device) != false
    case .open: false
    }
  }
  /// Nobody but the owner is heard: they wear the microphone.
  private var isWorn: Bool {
    guard audio.isMicrophoneWorn else { return false }
    return switch audio.way {
    case .headphones: true
    case .unsure(let device): settings.values.wears(device) == true
    case .open: false
    }
  }

  @discardableResult
  private func after(_ time: Duration, _ act: @escaping @MainActor (LiveTalk) -> Void) -> Task<
    Void, Never
  > {
    let session = session
    let wait = clock.waitFromNow(time)
    return Task { [weak self] in
      guard (try? await wait()) != nil, !Task.isCancelled, let self,
        session == self.session
      else { return }
      act(self)
    }
  }
}

/// Sentences that the app says by itself in a live talk.
public struct LiveLines: Sendable {
  public let moment: String
  public let goesOn: String
  public let noConnection: String
  /// It ended without a sentence that could be read.
  public let onScreen: String

  public init(
    moment: String = "One moment.",
    goesOn: String = "I am still at it. You can close this, and I go on.",
    noConnection: String =
      "There is no connection. What you say is kept, and goes when it is back.",
    onScreen: String = "There is nothing to read out. Please look at the screen."
  ) {
    (self.moment, self.goesOn) = (moment, goesOn)
    (self.noConnection, self.onScreen) = (noConnection, onScreen)
  }
}

extension Clock where Duration == Swift.Duration {
  /// Count from the event itself, even when the task first runs after its deadline.
  fileprivate func waitFromNow(_ time: Swift.Duration) -> @Sendable () async throws -> Void {
    let deadline = now.advanced(by: time)
    return { try await self.sleep(until: deadline, tolerance: nil) }
  }

  /// How long it is since now.
  fileprivate func stamp() -> () -> Swift.Duration {
    let from = now
    return { from.duration(to: now) }
  }
}
