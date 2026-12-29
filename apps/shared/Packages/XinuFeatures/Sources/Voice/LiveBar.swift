import Look
import SwiftUI
import XinuCompat
import XinuSpeech

/// Opens a live talk with one tap.
struct LiveButton: View {
  let voice: Voice
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let isLarge = textSize.isAccessibilitySize
    let side = isLarge ? Size.fieldButtonLargest : Size.fieldButton
    let touch = isLarge ? Size.fieldLargest : Size.field
    Button {
      voice.toggleLive()
    } label: {
      Circle().fill(Tint.fill)
        .overlay {
          Image(systemName: "waveform").font(Letters.fieldSymbol)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).foregroundStyle(Tint.ink)
        }
        .frame(width: side, height: side)
        .frame(width: touch, height: touch).contentShape(.circle)
        .padding(-(touch - side) / 2)
    }
    .buttonStyle(.plain)
    .disabled(voice.talk.isInCall)
    .help("Talk live")
    .accessibilityLabel("Talk live")
    .accessibilityHint(
      voice.talk.isInCall
        ? Text(TalkWords.inCall) : Text("You speak freely and hear the answers")
    )
    .accessibilityIdentifier("composer.live")
  }
}

/// Stands in the place of the field for as long as a live talk goes on: what is happening, a rest, and the end.
struct LiveBar: View {
  let live: LiveTalk
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let bar =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.s))
      : AnyLayout(HStackLayout(spacing: Space.s))
    VStack(alignment: .leading, spacing: Space.s) {
      if live.canRecover {
        WordButton("Recover last words", .ink, id: "live.recover") {
          Task { await live.recoverWords() }
        }
        .disabled(live.isRecovering)
      }
      if live.offersStop {
        HStack(spacing: Space.s) {
          Text("Quiet now. Work continues.").font(Letters.small).foregroundStyle(Tint.text2)
          WordButton("Stop it", .ink, id: "live.stop_work") { Task { await live.stopWork() } }
        }
      }
      bar {
        HStack(spacing: Space.s) {
          Image(systemName: symbol).font(Letters.fieldSymbol)
            .symbolEffect(
              .variableColor.iterative, isActive: live.isHearing && !reduceMotion
            )
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: TalkWords.live(live.state)).font(Letters.entry)
              .accessibilityIdentifier("live.state")
            if let note = live.note {
              Text(verbatim: TalkWords.live(note)).font(Letters.small).foregroundStyle(Tint.text2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("live.note")
            }
          }
          .accessibilityElement(children: .combine)
          .accessibilityAddTraits(.updatesFrequently)
        }
        .foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: Space.l) {
          if live.canGoOn {
            WordButton("Go on", .ink, id: "live.go_on") { live.goOn() }
          } else {
            WordButton("Pause", id: "live.pause") { live.hold(.byOwner) }
          }
          Pill("End", size: .small, id: "live.end") { live.end() }
        }
        .disabled(live.state == .ending)
      }
    }
    .padding(.horizontal, Compat.isPhone ? Corner.menu : Space.card)
    .padding(.vertical, Space.s)
    .frame(minHeight: textSize.isAccessibilitySize ? Size.fieldLargest : Size.field)
    .floating(.field)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Live talk")
    .sensoryFeedback(.impact(weight: .light), trigger: live.state == .listening) { _, now in now }
  }

  private var symbol: String {
    switch live.state {
    case .speaking: "speaker.wave.2"
    case .held: "pause"
    default: "waveform"
    }
  }
}

/// What the owner is saying, where it will stand as their message. Nothing but this view follows it.
struct LiveSaid: View {
  let thread: ThreadModel
  let space: CGFloat
  @Environment(\.voice) private var voice

  var body: some View {
    if let voice, let live = voice.live, voice.field?.model === thread {
      let words = [live.sending, live.said]
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
      if !words.isEmpty {
        TalkSide(isOwner: true) { Bubble(words.joined(separator: " "), from: .owner) }
          .opacity(Fade.waiting)
          .padding(.top, space)
          .accessibilityAddTraits(.updatesFrequently)
          .accessibilityIdentifier("thread.live_said")
      }
    }
  }
}
