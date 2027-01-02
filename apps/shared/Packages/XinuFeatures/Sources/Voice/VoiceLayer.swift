import SwiftUI
import XinuCards
import XinuSync

extension View {
  /// The button in the field listens for this talk while it is on the screen, and its answers may be read aloud.
  func talks(_ model: ThreadModel, _ stage: Stage, hasField: Bool) -> some View {
    modifier(VoiceLayer(model: model, stage: stage, hasField: hasField))
  }
}

private struct VoiceLayer: ViewModifier {
  let model: ThreadModel
  let stage: Stage
  /// The field is there to be seen. Without it nobody could tell that somebody listens.
  let hasField: Bool
  @Environment(\.talkGear) private var gear

  func body(content: Content) -> some View {
    let voice = gear.map { Voice.of(stage, $0, model.workspace) }
    content
      .environment(\.voice, voice)
      .background { if let voice { VoiceEar(voice: voice, model: model, hasField: hasField) } }
  }
}

/// Apart from the screen, so that the words of a bot that come in draw nothing anew but this.
private struct VoiceEar: View {
  let voice: Voice
  let model: ThreadModel
  let hasField: Bool

  /// What decides whether there is something new to read. The words as they are written are not in it.
  private struct Said: Equatable {
    let isLoaded: Bool
    let isLive: Bool
    let runs: Int
    let messages: [String]
    let blocks: Int
    let cards: Int
    let waiting: Int
    /// Only in a live talk: how far the words are that a bot is writing.
    let steps: Int
    let run: String
  }

  private var said: Said {
    let content = model.content
    return Said(
      isLoaded: model.isLoaded, isLive: model.workspace.link.isLive,
      runs: model.workspace.live.runs.count,
      messages: content.messages.suffix(20).map { "\($0.id) \($0.runId ?? "")" },
      blocks: content.messages.suffix(20).reduce(0) { $0 + $1.blocks.count },
      cards: content.cards.count, waiting: content.outbox.count,
      steps: isLiveTalk ? model.workspace.live.steps : 0,
      run: isLiveTalk ? content.run.map { "\($0.id) \($0.state)" } ?? "" : "")
  }

  private var isLiveTalk: Bool { voice.live?.isOn == true }
  private var isTalking: Bool { voice.talk.state.isHearing || voice.talk.state.isSpeaking }

  var body: some View {
    Color.clear.accessibilityHidden(true).allowsHitTesting(false)
      .onAppear(perform: look)
      .onChange(of: hasField, look)
      .onChange(of: model.composer.edits) {
        guard voice.field?.model === model else { return }
        voice.talk.touched()
        voice.live?.touched()
      }
      .onDisappear {
        voice.close(model)
        if voice.live?.isOn != true { tell(false) }
        if !isTalking { EarSign.shared.isTalking = false }
      }
      .task { await voice.talk.follow() }
      .task { await voice.live?.follow() }
      .task(id: model.isLoaded) { await voice.lookAtLanguage() }
      .onChange(of: said, initial: true) { voice.hear() }
      // A talk that lies under another page does not listen.
      .onChange(of: TalkCommand.shared.wish) {
        if voice.field?.model === model { voice.follow(.shared) }
      }
      .staysOpen(
        model.workspace,
        while: isTalking || isLiveTalk
      )
      .onChange(of: isTalking) { _, isOn in EarSign.shared.isTalking = isOn }
      .onChange(of: isLiveTalk) { _, isOn in tell(isOn) }
  }

  private func tell(_ isOn: Bool) {
    voice.gear.live?.keepsAwake(isOn)
    EarSign.shared.set(.live, isOn)
  }

  private func look() {
    guard hasField else { return voice.cover(model) }
    voice.open(model)
    voice.follow(.shared)
  }
}
