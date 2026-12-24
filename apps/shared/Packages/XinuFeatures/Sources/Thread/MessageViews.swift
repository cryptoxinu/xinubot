import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The owner's words, in a bubble on the right. The state line sits below it.
struct OwnerBubble: View {
  let blocks: [MessageBlock]
  let stage: Stage
  var isWaiting = false

  var body: some View {
    VStack(alignment: .trailing, spacing: Space.xs) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        switch block {
        case .text(let text):
          Text(verbatim: text.text).lineSpacing(Space.hair)
            .foregroundStyle(Tint.onBubble)
            .textSelection(.enabled)
            .padding(.horizontal, Space.l - Space.hair)
            .padding(.vertical, Space.s + Space.hair)
            .background(Tint.bubble, in: .rect(cornerRadius: Corner.bubble))
        case .attachment(let file): AttachmentView(file: file, stage: stage)
        default: EmptyView()
        }
      }
    }
    .opacity(isWaiting ? 0.6 : 1)
    .frame(maxWidth: .infinity, alignment: .trailing)
    .padding(.leading, Space.xxl)
  }
}

/// A picture as a picture, any other file as a row.
struct AttachmentView: View {
  let file: AttachmentBlock
  let stage: Stage
  @State private var image: Image?
  private static let tallest: CGFloat = 260

  var body: some View {
    Group {
      if let image {
        image.resizable().scaledToFit().frame(maxHeight: Self.tallest)
          .clipShape(.rect(cornerRadius: Corner.bubble))
          .accessibilityLabel(Text("Picture: \(file.name)"))
      } else {
        FileRow(file: ShownFile(file), stage: stage).padding(Space.m)
          .background(Tint.card, in: .rect(cornerRadius: Corner.bubble))
      }
    }
    .task(id: file.blob) {
      guard ShownFile(file).symbol == "photo", image == nil,
        let data = try? await stage.host.blob(file.blob)
      else { return }
      image = Compat.image(data)
    }
  }
}

/// A bot's words, across the whole width, so that a long answer reads like a page.
struct BotWords: View {
  let bot: BotFace
  let text: String
  let startsTurn: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if startsTurn { TurnHead(bot: bot) }
      MarkdownView(text)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct TurnHead: View {
  let bot: BotFace

  var body: some View {
    HStack(spacing: Space.s) {
      Face(bot)
      Text(bot.name).font(.subheadline.weight(.semibold))
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

/// The words that are being written. Nothing but this view follows them.
struct LiveWords: View {
  let live: LiveText
  let bot: BotFace
  let startsTurn: Bool

  var body: some View {
    BotWords(bot: bot, text: live.shown, startsTurn: startsTurn)
      // A listener hears the whole answer when it is there, and not each word on its own.
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text("\(bot.name) is writing"))
      .accessibilityAddTraits(.updatesFrequently)
  }
}

struct MessageView: View {
  let message: MessageRecord
  let bot: BotFace
  let startsTurn: Bool
  let stage: Stage
  let quote: (String) -> Void

  var body: some View {
    Group {
      switch message.role {
      case .owner: OwnerBubble(blocks: message.blocks, stage: stage)
      case .bot: botBlocks
      case .peer: PeerNote(text: words)
      default: SystemLine(text: Text(MarkedText.attributed(words)))
      }
    }
    .contextMenu {
      Button("Copy", systemImage: "doc.on.doc") { Compat.copy(words) }
      if message.role == .bot {
        Button("Quote", systemImage: "text.quote") { quote(words) }
      }
    }
    .accessibilityIdentifier("message.\(message.role.rawValue)")
  }

  private var words: String {
    MarkedText.words(of: message.blocks)
  }

  private var botBlocks: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if !words.isEmpty { BotWords(bot: bot, text: words, startsTurn: startsTurn) }
      ForEach(files, id: \.blob) { AttachmentView(file: $0, stage: stage) }
    }
  }

  private var files: [AttachmentBlock] {
    message.blocks.compactMap { if case .attachment(let file) = $0 { file } else { nil } }
  }
}

/// What another bot said to this one.
private struct PeerNote: View {
  let text: String

  var body: some View {
    MarkdownView(text).font(.subheadline).foregroundStyle(Tint.quiet).padding(Space.m)
      .overlay {
        RoundedRectangle(cornerRadius: Corner.small).strokeBorder(Tint.hairline)
      }
  }
}

struct SystemLine: View {
  let text: Text

  var body: some View {
    text.font(.footnote).foregroundStyle(Tint.quiet).multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
  }
}

struct MomentLine: View {
  let at: Millis
  let now: Date

  var body: some View {
    SystemLine(text: Text(words)).padding(.top, Space.s)
  }

  private var words: String {
    let date = Date(millis: at)
    if Calendar.current.isDate(date, inSameDayAs: now) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    return date.formatted(.dateTime.weekday(.wide).day().month(.wide).hour().minute())
  }
}

/// A message that is still on this device, with what the owner can do about it.
struct WaitingMessage: View {
  let item: OutboxItem
  let stage: Stage
  let outbox: any Outbox

  var body: some View {
    VStack(alignment: .trailing, spacing: Space.xs) {
      OwnerBubble(blocks: item.blocks, stage: stage, isWaiting: item.state != .accepted)
        .contextMenu {
          Button("Copy", systemImage: "doc.on.doc") {
            Compat.copy(MarkedText.words(of: item.blocks))
          }
        }
      HStack(spacing: Space.xs) {
        if isStuck {
          Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Tint.bad)
            .accessibilityHidden(true)
        }
        Text(words).accessibilityIdentifier("message.state")
      }
      .font(.caption).foregroundStyle(Tint.quiet)
      if isStuck {
        HStack(spacing: Space.s) {
          // The same words would be refused again. A long press on the message copies them.
          if item.maxBytes == nil {
            Button("Send again") { act { try await outbox.resend(item.id) } }
              .accessibilityIdentifier("message.resend")
          }
          Button("Delete", role: .destructive) { act { try await outbox.discard(item.id) } }
            .accessibilityIdentifier("message.delete")
        }
        .font(.footnote.weight(.semibold))
        .buttonStyle(.bordered).buttonBorderShape(.capsule)
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func act(_ work: @escaping () async throws -> Void) {
    Task { do { try await work() } catch { stage.problem = Words.problem(error) } }
  }

  private var isStuck: Bool { [.expired, .refused, .held].contains(item.state) }

  private var words: String {
    switch item.state {
    case .queued, .sending: "Waiting to send"
    case .accepted: "Sent"
    case .expired: "Not sent in time"
    case .held: "From before you paired again"
    case .refused:
      item.maxBytes.map(Words.tooLong) ?? item.lastError.map(Words.refusal) ?? "Not taken"
    }
  }
}

/// What the bot is doing now. It is drawn only while the link is live.
struct WorkingLine: View {
  let bot: BotFace
  let run: RunStatus
  let startsTurn: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if startsTurn { TurnHead(bot: bot) }
      HStack(spacing: Space.s) {
        Image(systemName: run.needs == nil ? "ellipsis" : "hand.raised.fill")
          .font(.title3.weight(.bold))
          .foregroundStyle(run.needs == nil ? bot.colour : Tint.warn)
          .symbolEffect(.variableColor.iterative, isActive: run.needs == nil && !reduceMotion)
          .accessibilityHidden(true)
        Text(Self.words(run)).font(.subheadline).foregroundStyle(Tint.quiet)
          .contentTransition(.opacity)
          .lineLimit(2)
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("thread.working")
  }

  static func words(_ run: RunStatus) -> String {
    switch run.needs {
    case .approval: return "Waits for your approval"
    case .question: return "Waits for your answer"
    case .draftReview: return "Waits for you to look at a draft"
    case .challenge: return "Waits at a check on a website"
    case .unlock: return "This step needs your Mac unlocked"
    case .signIn: return "Waits for a sign-in"
    case .child: return "Waits for a helper"
    case .ownerTakeover: return "You have control"
    case .limit: return "Stopped at a spending limit"
    case .unknown, nil: break
    }
    if run.state == .queued { return "Starts soon" }
    return run.progress.map { MarkedText.hasMarks($0) ? "Working" : $0 } ?? "Thinking"
  }

  static func ending(_ run: RunStatus) -> String {
    switch run.state {
    case .cancelled: "Stopped"
    case .outOfBudget: "Stopped at a spending limit"
    case .outcomeUnknown: "It is not known whether the last step went through"
    default: "This did not work out"
    }
  }
}
