import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuSpeech

/// What stands over the field about talking. There is one at a time, and what the owner has to answer comes first.
enum TalkPrompt: Equatable {
  case microphone
  case download(bytes: Int64?)
  case downloading(Double?)
  /// The microphone is not open yet, or not any more, and there are words that came until then.
  case moment(String)
  case hearing(String)
  case leaving(String)
  case reading
  case failed(TalkFailure)
  case note(TalkNote)
  /// What was left to say when a live talk ended.
  case liveNote(LiveTalk.Note)
  case told(Voice.Told)
  case readAloud
  case worn(SoundDevice)
  case language(String)
  case inCall

  @MainActor static func now(_ voice: Voice) -> TalkPrompt? {
    let talk = voice.talk
    let heard = talk.heard.stable + talk.heard.tentative
    if talk.state == .listening { return .hearing(heard) }
    if talk.state.isHearing { return .moment(heard) }
    if talk.isLeaving, case .review(let words) = talk.state { return .leaving(words) }
    switch talk.question {
    case .microphone: return .microphone
    case .download(let bytes): return .download(bytes: bytes)
    case .downloading(let part): return .downloading(part)
    case nil: break
    }
    if case .failed(let failure) = talk.state { return .failed(failure) }
    if let note = talk.note { return .note(note) }
    if let told = voice.told { return .told(told) }
    if let live = voice.live {
      // The bar in the place of the field says all else.
      if live.isOn { return nil }
      if case .failed(let failure) = live.state { return .failed(failure) }
      if let note = live.note { return .liveNote(note) }
    }
    if talk.state.isSpeaking { return .reading }
    if voice.asksToRead { return .readAloud }
    if let device = voice.asksWorn { return .worn(device) }
    if let language = voice.otherLanguage { return .language(language) }
    return talk.isInCall ? .inCall : nil
  }
}

extension TalkPrompt {
  /// Words of the owner that are not in the field.
  fileprivate var said: String? {
    switch self {
    case .moment(let words), .hearing(let words), .leaving(let words):
      let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
      return words.isEmpty ? nil : words
    default: return nil
    }
  }
}

extension TalkPrompt {
  /// Its answers weigh the same, and each looks like one.
  fileprivate var isChoice: Bool {
    switch self {
    case .readAloud, .worn, .language: true
    default: false
    }
  }
}

struct TalkLine: View {
  let voice: Voice

  var body: some View {
    if let prompt = TalkPrompt.now(voice) {
      VStack(alignment: .leading, spacing: Space.s) {
        words(prompt).font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("composer.talk.line")
        if let said = prompt.said {
          // The newest words are at the end, and they stay in sight.
          Text(verbatim: said).font(Letters.entry).foregroundStyle(Tint.ink)
            .lineLimit(Size.fieldLines).truncationMode(.head)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("composer.talk.said")
        }
        // Beside each other as long as each of them stays on one line.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: prompt.isChoice ? Space.s : Space.l) { buttons(prompt) }
          VStack(alignment: .leading, spacing: Space.s) { buttons(prompt) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .contain)
      .task(id: told) {
        guard let told else { return }
        try? await Task.sleep(for: Self.stays)
        if !Task.isCancelled { voice.forget(told) }
      }
    }
  }

  private static let stays: Duration = .seconds(8)
  private var told: Voice.Told? { voice.told }
  private var talk: Talk { voice.talk }

  private func words(_ prompt: TalkPrompt) -> Text {
    switch prompt {
    case .microphone: Text(TalkWords.whyMicrophone)
    case .download(let bytes):
      Text(
        TalkWords.download(
          TalkWords.language(voice.settings.locale.identifier), bytes: bytes))
    case .downloading(let part): Text(TalkWords.downloading(part))
    case .moment: Text(TalkWords.moment)
    case .hearing: Text(TalkWords.listening)
    case .leaving: Text(TalkWords.leaving)
    case .reading: Text(TalkWords.reading)
    case .failed(let failure): Text(TalkWords.failure(failure))
    case .note(let note): Text(TalkWords.note(note))
    case .liveNote(let note): Text(TalkWords.live(note))
    case .told(let told): Text(verbatim: told.words)
    case .readAloud: Text(TalkWords.readAloud)
    case .worn(let device): Text(TalkWords.worn(device.name))
    case .language(let language): Text(TalkWords.offer(TalkWords.language(language)))
    case .inCall: Text(TalkWords.inCall)
    }
  }

  @ViewBuilder private func buttons(_ prompt: TalkPrompt) -> some View {
    switch prompt {
    case .microphone:
      word("Allow the microphone", "allow") { Task { await talk.allowMicrophone() } }
      later
    case .download:
      word("Download", "download") { talk.startDownload() }
      later
    case .downloading(let part):
      // What the system does by itself goes on whatever is tapped here.
      if part != nil { word("Cancel", "cancel") { talk.dropQuestion() } }
    case .moment, .hearing: cancel("Cancel")
    case .leaving: cancel("Undo")
    case .reading: word("Stop speaking", "quiet") { talk.stopSpeaking() }
    case .failed(.microphoneDenied):
      word("Open Settings", "settings", act: { voice.gear.openSettings() })
    case .failed, .note, .liveNote, .inCall: EmptyView()
    case .told: word("Undo", "undo") { voice.undo() }
    case .readAloud:
      choice("With headphones", "headphones") { voice.reads(.headphones) }
      choice("Always", "always") { voice.reads(.always) }
      choice("No", "never") { voice.reads(.off) }
    case .worn(let device):
      choice("Yes, only I hear it", "worn") { voice.says(isWorn: true, device) }
      choice("No, a loudspeaker", "aloud") { voice.says(isWorn: false, device) }
    case .language(let language):
      choice("Yes", "language.yes") { voice.answer(language: language, listens: true) }
      choice("No", "language.no") { voice.answer(language: language, listens: false) }
    }
  }

  private func cancel(_ title: LocalizedStringKey) -> some View {
    WordButton(title, .ink, id: "composer.talk.cancel") { talk.cancel() }
      .keyboardShortcut(.cancelAction)
  }

  private var later: some View {
    WordButton("Not now", id: "composer.talk.later") { talk.dropQuestion() }
  }

  private func choice(
    _ title: LocalizedStringKey, _ id: String, act: @escaping () -> Void
  ) -> some View {
    Pill(title, .pale, size: .small, id: "composer.talk.\(id)", action: act)
  }

  private func word(
    _ title: LocalizedStringKey, _ id: String, act: @escaping () -> Void
  ) -> some View {
    WordButton(title, .ink, id: "composer.talk.\(id)", action: act)
  }
}
