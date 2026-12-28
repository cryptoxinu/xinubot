import Look
import SwiftUI
import XinuCompat
import XinuSpeech

/// Hold it and talk, or tap it and tap it again. Whoever slides away from it takes the words back.
struct TalkButton: View {
  let talk: Talk
  /// The system may take the touch away, and then this falls back as it does when the finger lifts.
  @GestureState private var isDown = false
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let isLarge = textSize.isAccessibilitySize
    let side = isLarge ? Size.fieldButtonLargest : Size.fieldButton
    let touch = isLarge ? Size.fieldLargest : Size.field
    let rim = (touch - side) / 2
    return Circle().fill(isOn ? Tint.ink : Tint.fill)
      .overlay {
        Image(systemName: isListening ? "waveform" : "mic").font(Letters.fieldSymbol)
          .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
          .foregroundStyle(isOn ? Tint.onInk : Tint.ink)
      }
      .frame(width: side, height: side)
      .frame(width: touch, height: touch).contentShape(.circle)
      .gesture(
        DragGesture(minimumDistance: 0)
          .updating($isDown) { _, isDown, _ in isDown = true }
          .onChanged { drag in
            let away = max(abs(drag.translation.width), abs(drag.translation.height))
            if away > 2 * Size.touch, talk.state.isHearing { talk.cancel() }
          }
      )
      .onChange(of: isDown) { _, isDown in if isDown { talk.press() } else { talk.release() } }
      // With the keyboard of the Mac, where the button has the focus.
      .focusable(!Compat.isPhone)
      .onKeyPress(.space) {
        talk.toggle()
        return .handled
      }
      .padding(-rim)
      .disabled(talk.isInCall)
      .sensoryFeedback(.impact(weight: .light), trigger: talk.state == .listening) { _, now in now }
      .accessibilityElement()
      .accessibilityLabel(name)
      .accessibilityHint(
        talk.isInCall ? Text(TalkWords.inCall) : Text("Turns your words into text")
      )
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { talk.toggle() }
      .accessibilityIdentifier("composer.talk")
      .help(name)
  }

  private var isOn: Bool { talk.state.isHearing }
  private var isListening: Bool { talk.state == .listening }
  private var name: LocalizedStringKey {
    switch talk.state {
    case .listening: "Stop talking"
    case .preparing: "Cancel"
    default: "Talk"
    }
  }
}
