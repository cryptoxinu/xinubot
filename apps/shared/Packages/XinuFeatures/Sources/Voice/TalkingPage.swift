import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSpeech
import XinuSync

/// How this device listens and speaks, in one sentence, and the voice of one bot.
enum TalkingSurface: Surface {
  nonisolated static let id = "talking"

  static func route(_ bot: BotFace) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["bot": bot.slug, "name": bot.name])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    TalkingSheet(
      stage: context.stage, bot: parameters["bot"] ?? "", name: parameters["name"] ?? "")
  }
}

private struct TalkingSheet: View {
  let stage: Stage
  let bot: Slug
  let name: String
  @Environment(\.talkGear) private var gear

  var body: some View {
    if let gear, let workspace = stage.host as? Workspace {
      TalkingPage(voice: Voice.of(stage, gear, workspace), bot: bot, name: name) {
        stage.surface = nil
      }
    }
  }
}

struct TalkingPage: View {
  let voice: Voice
  let bot: Slug
  let name: String
  let close: () -> Void
  @Environment(\.wakeDesk) private var wake

  var body: some View {
    AskSheet(alignment: .leading) {
      Text("Talking").titleLetters().accessibilityAddTraits(.isHeader)
      VStack(alignment: .leading, spacing: Space.xs) {
        reading
        wearing
        sending
        listening
        sounding
        calling
      }
      .font(Letters.lead.medium).foregroundStyle(Tint.ink)
      // One step larger, and "headphones" no longer fits into its pill: it would be broken before its last letter.
      .dynamicTypeSize(...DynamicTypeSize.accessibility4)
      Text(
        "\(TalkWords.whyMicrophone) This holds for this \(Compat.deviceWord) alone. \(TalkWords.overBluetooth) \(TalkWords.inEnglish)"
      )
      .font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      if voice.live != nil {
        Text(verbatim: TalkWords.aboutLive).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let wake {
        WakeTrouble(desk: wake)
        Text(verbatim: WakeWords.about).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      } else if Compat.isPhone {
        Text(verbatim: WakeWords.onPhone).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("talking.siri")
      }
      if voice.talk.note == .noVoice {
        Text(TalkWords.note(.noVoice)).font(Letters.small).foregroundStyle(Tint.text2)
      }
    } buttons: {
      Pill("Done", size: .large, id: "talking.done", action: close)
    }
    .onAppear { voice.talk.lookAround() }
    .onDisappear { if voice.talk.sampling != nil { voice.talk.stopSpeaking() } }
  }

  private var reading: some View {
    Sentence {
      Text("When I speak, answers are read aloud")
      InlinePill(TalkWords.when(values.speakReplies), id: "talking.when") {
        ForEach(TalkValues.SpeakReplies.allCases.filter { $0 != values.speakReplies }, id: \.self) {
          when in Button(TalkWords.when(when)) { voice.reads(when) }
        }
      }
      if values.speakReplies != .off {
        Text("at")
        InlinePill(TalkWords.speed(values.rate), id: "talking.rate") {
          ForEach(Self.rates.filter { $0 != values.rate }, id: \.self) { rate in
            Button(TalkWords.speed(rate)) { voice.settings.values.rate = rate }
          }
        }
      }
    }
  }

  /// Only while something plays of which the system cannot tell what it is.
  @ViewBuilder private var wearing: some View {
    if case .unsure(let device) = voice.talk.way {
      let isWorn = values.wears(device)
      Sentence {
        Text(verbatim: "“\(device.name)”")
        Text("is")
        InlinePill(isWorn.map(TalkWords.isWorn) ?? TalkWords.isUnsaid, id: "talking.worn") {
          ForEach([true, false].filter { $0 != isWorn }, id: \.self) { answer in
            Button(TalkWords.isWorn(answer)) { voice.says(isWorn: answer, device) }
          }
        }
      }
    }
  }

  private var sending: some View {
    Sentence {
      Text("What I say")
      InlinePill(TalkWords.sends(values.sendOnRelease), id: "talking.send") {
        Button(TalkWords.sends(!values.sendOnRelease)) {
          voice.settings.values.sendOnRelease.toggle()
        }
      }
    }
  }

  private var listening: some View {
    Sentence {
      Text("I speak")
      InlinePill(
        TalkWords.language(voice.settings.locale.identifier), id: "talking.language"
      ) {
        ForEach(languages, id: \.self) { language in
          Button(TalkWords.language(language)) { voice.settings.values.language = language }
        }
      }
    }
  }

  @ViewBuilder private var sounding: some View {
    if !bot.isEmpty, let own = voice.voice(of: bot) {
      Sentence {
        Text("\(name) sounds like")
        InlinePill(own.name, id: "talking.voice") {
          ForEach(voice.voices.filter { $0.id != own.id }) { other in
            Button(other.name) {
              voice.pick(other, for: bot)
              voice.sample(other, as: name)
            }
          }
        }
        Pill(
          voice.talk.sampling == own.id ? "Stop" : "Hear it", .pale, size: .small,
          id: "talking.hear"
        ) { voice.sample(own, as: name) }
      }
    }
  }

  /// Off until the owner switches it on, for this bot and this Mac.
  @ViewBuilder private var calling: some View {
    if !bot.isEmpty, let wake {
      let isOn = wake.has(bot)
      Sentence {
        Text("When I say “\(name)”")
        InlinePill(WakeWords.does(isOn), id: "talking.wake") {
          Button(WakeWords.does(!isOn)) { wake.set(bot, !isOn) }
        }
      }
    }
  }

  private var values: TalkValues { voice.settings.values }
  private static let rates = Array(
    stride(from: TalkValues.slowest, through: TalkValues.fastest, by: TalkValues.step))

  /// Those that the owner has set up on this device, and the ones that were offered here.
  private var languages: [String] {
    let now = voice.settings.locale.identifier(.bcp47)
    var seen: Set<String> = [now]
    return (Locale.preferredLanguages + values.offered.sorted()).filter { seen.insert($0).inserted }
  }
}
