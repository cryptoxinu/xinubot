import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSpeech
import XinuStore
import XinuSync

/// Talking with the bots on this device: one for the whole app, which listens for the talk that is on the screen.
@MainActor @Observable
final class Voice {
  /// A setting that was just said or typed, and what held before it.
  struct Told: Identifiable, Equatable {
    let id = UUID()
    let words: String
    let before: TalkValues
  }

  let gear: TalkGear
  let settings: TalkSettings
  let talk: Talk
  /// Nil on a device that cannot listen and speak at once.
  let live: LiveTalk?
  private(set) var field: VoiceField?
  private(set) var told: Told?
  /// The first reply that could be read aloud is here, and the owner has not said yet whether they want that.
  private(set) var asksToRead = false
  /// What was not read because the owner has first to say something. It is read once they have.
  private var held: [SpokenText] = []
  /// It plays over this, and only the owner knows whether they wear it.
  var asksWorn: SoundDevice? {
    // It fell silent because the sound went over to this, or it waits to be read there.
    talk.isCutOff || (!held.isEmpty && !talk.isSilenced) ? talk.unsaid : nil
  }
  /// The owner writes in this language, and the button listens for another one.
  private(set) var otherLanguage: String?
  /// Grows with each message that went by itself.
  private(set) var sends = 0

  @ObservationIgnored private let device: DeviceId
  @ObservationIgnored private var reader: ReplyReader
  @ObservationIgnored private var restarts = 0
  /// The owner ended a live talk and has said nothing since. The rest of its answers is only to be seen.
  @ObservationIgnored private var isAfterLive = false
  @ObservationIgnored private lazy var installed = gear.voices.all()

  static func of(_ stage: Stage, _ gear: TalkGear, _ workspace: Workspace) -> Voice {
    let device = workspace.deviceId
    return stage.lasting("voice") { Voice(gear, TalkSettings(device: device), device) }
  }

  init(
    _ gear: TalkGear, _ settings: TalkSettings, _ device: DeviceId,
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.gear = gear
    self.settings = settings
    self.device = device
    reader = ReplyReader(device: device)
    talk = Talk(
      input: gear.input, output: gear.output, audio: gear.audio, microphone: gear.microphone,
      settings: settings, clock: clock)
    live = gear.live.map { [talk] in
      LiveTalk(
        input: $0.input, output: $0.output, audio: gear.audio, talk: talk, settings: settings,
        clock: clock)
    }
  }

  // MARK: The talk on the screen

  func open(_ model: ThreadModel) {
    guard field?.model !== model else {
      live?.uncover()
      return
    }
    live?.leave()
    let field = VoiceField(model) { [weak self] in self?.take(setting: $0) ?? false }
    field.didSend = { [weak self] in self?.sends += 1 }
    field.didBegin = { [weak self] in
      guard let self else { return }
      (self.held, self.isAfterLive) = ([], self.live?.isOn == true)
    }
    talk.turn(to: field)
    self.field = field
    reader = ReplyReader(device: device)
    restarts = model.workspace.live.restarts[model.id, default: 0]
    (asksToRead, otherLanguage, told, held, isAfterLive) = (false, nil, nil, [], false)
  }

  /// The next talk may be there before this one is gone.
  func close(_ model: ThreadModel) {
    guard field?.model === model else { return }
    live?.leave()
    talk.turn(to: nil)
    field = nil
  }

  /// Another page lies over the talk. A live talk rests under it and goes on afterwards.
  func cover(_ model: ThreadModel) {
    guard field?.model === model, live?.isOn == true else { return close(model) }
    live?.hold(.covered)
  }

  /// One tap opens it, and one ends it.
  func toggleLive() { if live?.isOn == true { live?.end() } else { beginLive() } }

  private func beginLive(saying words: String = "") {
    guard let field, let live, !live.isOn, !talk.isInCall, !field.model.composer.isLocked else {
      if !words.isEmpty { field?.write(words) }
      return
    }
    (held, told, asksToRead) = ([], nil, false)
    live.link(isLive: field.model.workspace.link.isLive)
    live.begin(with: field, saying: words) { [weak self] words in
      guard let self else { return nil }
      let own = self.voice(of: self.field?.model.content.thread?.bot)
      return self.spoken(words, of: Self.own, by: own)
    }
  }
  /// The message that a sentence of the app itself belongs to: none in the talk.
  static let own = "own"

  /// What is being read aloud now, by whichever of the two reads.
  func reads(_ message: MessageId) -> Bool {
    talk.state == .speaking(messageId: message) || live?.state == .speaking(messageId: message)
  }
  func stopReading() {
    if live?.isSpeaking == true { live?.quiet() } else { talk.stopSpeaking() }
  }

  func follow(_ command: TalkCommand, at now: Date = Date()) {
    guard let field, let wish = command.take(in: field.model.id, at: now) else { return }
    if wish.isDraft { return field.write(wish.words) }
    if !wish.words.isEmpty { return beginLive(saying: wish.words) }
    if wish.isLive {
      if !wish.onlyStarts || live?.isOn != true { toggleLive() }
      return
    }
    if live?.isOn == true { return wish.onlyStarts ? () : toggleLive() }
    if wish.onlyStarts, talk.state.isHearing { return }
    talk.toggle()
  }

  // MARK: Settings that are said

  /// Whether that was all the owner said.
  func take(setting words: String) -> Bool {
    guard let said = SaidSetting(words) else { return false }
    let before = settings.values
    settings.values.set(said)
    if settings.values.hasAsked { asksToRead = false }
    told = Told(words: TalkWords.done(said, settings.values), before: before)
    return true
  }

  /// The same for what stands typed in the field. It then goes to no bot.
  func take(typed composer: ComposerState) -> Bool {
    guard composer.about == nil, composer.attachments.isEmpty, composer.readings.isEmpty,
      composer.ranges.isEmpty, take(setting: composer.text)
    else { return false }
    composer.text = ""
    return true
  }

  func undo() {
    if let told { settings.values = told.before }
    told = nil
  }
  func forget(_ told: Told) { if self.told == told { self.told = nil } }

  func reads(_ when: TalkValues.SpeakReplies) {
    (settings.values.speakReplies, settings.values.hasAsked) = (when, true)
    asksToRead = false
    if when == .off { held = [] }
    readHeld()
  }

  func says(isWorn: Bool, _ device: SoundDevice) {
    settings.values.say(isWorn: isWorn, device)
    if !isWorn {
      held = []
      if settings.values.speakReplies == .headphones { talk.stopSpeaking() }
    }
    readHeld()
  }

  private func readHeld() {
    guard talk.mayRead else { return }
    let lines = held
    held = []
    talk.read(lines)
  }

  // MARK: Reading aloud

  /// Looks at what the bot has said until now, and reads what is new of it.
  func hear() {
    guard let model = field?.model, model.isLoaded else { return }
    let lines = reader.take(
      ReplyReader.Now(
        messages: model.content.messages, cards: model.content.cards,
        runs: model.workspace.live.runs, waiting: Self.waiting(model.content.outbox),
        isLive: model.workspace.link.isLive, at: model.workspace.now(), running: running(model)))
    if let live, live.isOn { return readLive(lines, model, live) }
    guard !lines.isEmpty, !isAfterLive else { return }
    if !settings.values.hasAsked { asksToRead = true }
    talk.lookAround()
    let own = voice(of: model.content.thread?.bot)
    let new = lines.map { spoken($0.text, of: $0.messageId, by: own) }
    if talk.mayRead { return talk.read(new) }
    guard talk.unsaid != nil, !talk.isSilenced else { return }
    // Of an older reply nobody wants to hear the rest.
    held = held.filter { $0.messageId == new.last?.messageId } + new
  }

  private func readLive(_ lines: [ReplyReader.Line], _ model: ThreadModel, _ live: LiveTalk) {
    let restarts = model.workspace.live.restarts[model.id, default: 0]
    if restarts != self.restarts {
      self.restarts = restarts
      live.takeBack()
    }
    live.link(isLive: model.workspace.link.isLive)
    let own = voice(of: model.content.thread?.bot)
    live.read(lines.map { spoken($0.text, of: $0.messageId, by: own) })
    live.look(isOver: isAnswered(model))
  }

  /// The answer as it comes in. Only a live talk is read from it.
  private func running(_ model: ThreadModel) -> ReplyReader.Running? {
    guard live?.isOn == true else { return nil }
    let texts = model.workspace.live
    let now = texts.byThread[model.id]
    return ReplyReader.Running(
      run: model.content.run?.id, messageId: now?.id, blocks: now?.clean ?? [:],
      restarts: texts.restarts[model.id, default: 0])
  }

  /// The run of the owner's last message is known here and works no more.
  private func isAnswered(_ model: ThreadModel) -> Bool {
    let asked = model.content.messages.last { $0.role == .owner && $0.beside != true }
    // What was said last is not here yet, and the message before it is long answered.
    guard let asked, asked.id != field?.askedBefore,
      !model.content.outbox.contains(where: { $0.mutation.kind == .message }),
      let run = asked.runId ?? asked.clientOpId.flatMap({ model.workspace.live.runs[$0] }),
      let now = model.content.run
    else { return false }
    return now.id == run && !now.isActive
  }

  /// When each message was written that has not gone yet.
  private static func waiting(_ outbox: [OutboxItem]) -> [ClientOpId: Date] {
    let messages = outbox.filter { $0.mutation.kind == .message }
    return Dictionary(
      messages.map { ($0.id, Date(timeIntervalSince1970: TimeInterval($0.createdAt) / 1000)) },
      uniquingKeysWith: { first, _ in first })
  }

  func voice(of bot: Slug?) -> SystemVoice? {
    bot.flatMap {
      VoiceChoice.voice(
        for: $0, in: settings.locale, picked: settings.values.voice(of: $0), among: installed)
    }
  }
  var voices: [SystemVoice] { VoiceChoice.offered(in: settings.locale, among: installed) }

  func pick(_ voice: SystemVoice, for bot: Slug) { settings.values.pick(voice.id, for: bot) }

  func sample(_ voice: SystemVoice, as name: String) {
    if talk.sampling == voice.id { return talk.stopSpeaking() }
    talk.sample(spoken(TalkWords.sample(name), of: "sample", by: voice))
  }

  private func spoken(_ text: String, of message: String, by voice: SystemVoice?) -> SpokenText {
    SpokenText(
      text: text, locale: settings.locale, messageId: message, voice: voice?.id,
      rate: settings.values.rate)
  }

  // MARK: The language

  /// The owner's last messages were in another language than the one that is listened for. It is offered once.
  func lookAtLanguage() async {
    guard let model = field?.model, model.isLoaded,
      let language = TalkLanguage.other(than: settings.locale, in: model.content.messages),
      !settings.values.offered.contains(language)
    else { return }
    switch await gear.input.availability(for: Locale(identifier: language)) {
    case .ready, .needsDownload, .downloading: break
    case .unsupportedLocale, .unsupportedDevice, .microphoneDenied: return
    }
    if field?.model === model { otherLanguage = language }
  }

  func answer(language: String, listens: Bool) {
    settings.values.offered.insert(language)
    if listens { settings.values.language = language }
    otherLanguage = nil
  }
}
