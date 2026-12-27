import SwiftUI
import XinuCards
import XinuSync

extension View {
  /// The button in the field listens for this talk while it is on the screen, and its answers may be read aloud.
  func talks(_ model: ThreadModel, _ stage: Stage) -> some View {
    modifier(VoiceLayer(model: model, stage: stage))
  }
}

private struct VoiceLayer: ViewModifier {
  let model: ThreadModel
  let stage: Stage
  @Environment(\.talkGear) private var gear

  func body(content: Content) -> some View {
    let voice = gear.map { Voice.of(stage, $0, model.workspace) }
    content
      .environment(\.voice, voice)
      .background { if let voice { VoiceEar(voice: voice, model: model) } }
  }
}

/// Apart from the screen, so that the words of a bot that come in draw nothing anew but this.
private struct VoiceEar: View {
  let voice: Voice
  let model: ThreadModel

  private struct Said: Equatable {
    let isLoaded: Bool
    let messages: Int
    let last: String?
    let cards: Int
    let live: String?
  }

  var body: some View {
    let live = model.workspace.live.byThread[model.id]
    Color.clear.accessibilityHidden(true).allowsHitTesting(false)
      .onAppear {
        voice.open(model)
        voice.follow(.shared)
      }
      .onDisappear { voice.close(model) }
      .task { await voice.talk.follow() }
      .task(id: model.isLoaded) { await voice.lookAtLanguage() }
      .onChange(
        of: Said(
          isLoaded: model.isLoaded, messages: model.content.messages.count,
          last: model.content.messages.last?.id, cards: model.content.cards.count, live: live?.id),
        initial: true
      ) { voice.hear() }
      .onChange(of: live?.shown) { old, new in if Voice.endsSentence(old, new) { voice.hear() } }
      // A talk that lies under another page does not listen.
      .onChange(of: TalkCommand.shared.wish) {
        if voice.field?.model === model { voice.follow(.shared) }
      }
      .staysOpen(
        model.workspace, while: voice.talk.state.isHearing || voice.talk.state.isSpeaking)
  }
}
