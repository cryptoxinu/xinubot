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
  }

  // MARK: The talk on the screen

  func open(_ model: ThreadModel) {
    guard field?.model !== model else { return }
    let field = VoiceField(model) { [weak self] in self?.take(setting: $0) ?? false }
    field.didSend = { [weak self] in self?.sends += 1 }
    field.didBegin = { [weak self] in self?.held = [] }
    talk.turn(to: field)
    self.field = field
    reader = ReplyReader(device: device)
    (asksToRead, otherLanguage, told, held) = (false, nil, nil, [])
  }

  /// The next talk may be there before this one is gone.
  func close(_ model: ThreadModel) {
    guard field?.model === model else { return }
    talk.turn(to: nil)
    field = nil
  }

  func follow(_ command: TalkCommand, at now: Date = Date()) {
    guard field != nil, let wish = command.take(at: now) else { return }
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
        isLive: model.workspace.link.isLive, at: model.workspace.now()))
    guard !lines.isEmpty else { return }
    if !settings.values.hasAsked { asksToRead = true }
    talk.lookAround()
    let own = voice(of: model.content.thread?.bot)
    let new = lines.map { spoken($0.text, of: $0.messageId, by: own) }
    if talk.mayRead { return talk.read(new) }
    guard talk.unsaid != nil, !talk.isSilenced else { return }
    // Of an older reply nobody wants to hear the rest.
    held = held.filter { $0.messageId == new.last?.messageId } + new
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
