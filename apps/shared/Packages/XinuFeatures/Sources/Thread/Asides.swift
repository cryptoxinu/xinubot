import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// A bot at work on an answer in this talk, beside the work of the talk. It can be stopped alone.
struct AsideLine: View {
  let bot: BotFace
  /// It is the bot of the talk itself, whose job goes on.
  let isOwn: Bool
  let isStopping: Bool
  let stop: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    Abreast(alignment: .center, spacing: Space.ten) {
      ProgressLine(bot, state: .working, words: words)
      if !isStopping {
        QuietAction(.stop, id: "aside.stop", action: stop)
          .accessibilityLabel(Text("Stop only this answer"))
          .padding(.leading, textSize.isAccessibilitySize ? Self.underTheWords : 0)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("aside.\(bot.slug)")
  }

  /// Large letters put the button below the line. It stands under the words then, not under the face.
  private static var underTheWords: CGFloat {
    Space.xs + Size.Avatar.header * Avatar.mostGrowth + Space.ten
  }

  private var words: String {
    if isStopping { return "Stopping…" }
    return isOwn ? "Answers your question beside the work" : "\(bot.name) answers you"
  }
}

/// Which question the words below it answer. The work of the talk can have said something between the two.
struct AskedLine: View {
  /// Empty when the question is further up than what is here.
  let words: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.tight) {
      Image(systemName: "arrowshape.turn.up.left").accessibilityHidden(true)
      if words.isEmpty {
        Text("Answers a question from before")
      } else {
        Text("Answers “\(Text(verbatim: words).exactly())”").lineLimit(2)
      }
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine).accessibilityIdentifier("message.asked")
  }
}

/// What another bot said in this talk, under its own name.
struct PeerNote: View {
  let text: String
  /// Nil for a message that does not say which bot it is from. The mark of the app stands before it then.
  let guest: BotFace?

  var body: some View {
    TalkSide(isOwner: false) {
      Bubble(from: .bot) {
        HStack(alignment: .top, spacing: Space.s) {
          // The picture is hidden from who listens, so the words are on something of their own in its place.
          Avatar(guest ?? .app, size: Size.Avatar.inline)
            .overlay {
              Color.clear.accessibilityElement().accessibilityAddTraits(.words)
                .accessibilityLabel(
                  guest.map { Text("From \($0.name)") } ?? Text("From another bot"))
            }
          VStack(alignment: .leading, spacing: Space.hair) {
            if let guest {
              Text(verbatim: guest.name).exactly().font(Letters.small.medium)
                .foregroundStyle(Tint.text2).accessibilityHidden(true)
            }
            MarkdownView(text)
          }
        }
      }
    }
  }
}
