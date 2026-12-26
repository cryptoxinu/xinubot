import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The owner's words, in a bubble on the right.
struct OwnerBubble: View {
  let blocks: [MessageBlock]
  let stage: Stage
  /// The Mac has it. Only then does it show what went to the vault.
  var message: MessageRecord?
  var isWaiting = false
  /// Nothing stands below it then. The eye sees it in the pale bubble, and a listener hears it.
  var isSending = false

  var body: some View {
    TalkSide(isOwner: true) {
      VStack(alignment: .trailing, spacing: Space.sender) {
        ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
          Group {
            switch block {
            case .text(let text): OwnerText(block: text, message: message, stage: stage)
            case .attachment(let file): AttachmentView(file: file, stage: stage)
            default: EmptyView()
            }
          }
          .accessibilityValue(isSending ? Text("Sending") : Text(verbatim: ""))
        }
      }
    }
    .opacity(isWaiting ? Fade.waiting : 1)
  }
}

/// A picture as a picture, any other file as a row.
struct AttachmentView: View {
  let file: AttachmentBlock
  let stage: Stage
  @State private var drawn = DrawnFile()

  private var shown: ShownFile { ShownFile(file) }

  var body: some View {
    Group {
      if let image = drawn.image(of: shown) {
        image.resizable().scaledToFit().frame(maxHeight: Size.picture)
          .clipped(to: .bubble)
          .accessibilityLabel(Text("Picture: \(file.name)"))
      } else {
        FileView(file: shown, stage: stage, hasPage: !shown.isPicture)
      }
    }
    .draws(shown, from: stage, into: $drawn) {
      guard shown.isPicture, let data = try? await stage.host.unaskedBlob(file.blob) else {
        return nil
      }
      return await Compat.picture(data, longest: Int(Size.column) * 3)
    }
  }
}

/// A bot's words in its bubble.
struct BotWords: View {
  let text: String

  var body: some View {
    TalkSide(isOwner: false) { Bubble(from: .bot) { MarkdownView(text) } }
  }
}

/// The words that are being written. Nothing but this view follows them.
struct LiveWords: View {
  let live: LiveText
  let bot: BotFace

  var body: some View {
    BotWords(text: live.shown)
      // A listener hears the whole answer when it is there, and not each word on its own.
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text("\(bot.name) is writing"))
      .accessibilityAddTraits(.updatesFrequently)
  }
}

struct MessageView: View {
  let message: MessageRecord
  let bot: BotFace
  let stage: Stage
  let quote: (String) -> Void
  /// Opens a new thread that goes on from here. Nil while the Mac cannot make one.
  var goOn: (() -> Void)?
  /// It was said in the thread that this one goes on from.
  var isEarlier = false

  var body: some View {
    Group {
      if let tap = message.tap {
        // Code wrote it for the owner's tap, so it never looks like the owner's own words.
        EventLine(Text("You tapped \u{201C}\(Text(MarkedText.attributed(tap)))\u{201D}"))
      } else {
        words(of: message.role)
      }
    }
    .contextMenu {
      let offers = MessageOffer.on(message, isEarlier: isEarlier)
      Button("Copy", systemImage: "doc.on.doc") { Compat.copy(message.words) }
      if offers.contains(.quote) {
        Button("Quote", systemImage: "text.quote") { quote(message.words) }
      }
      if offers.contains(.goOn) {
        Button {
          goOn?()
        } label: {
          Label("New thread from here", systemImage: "arrow.triangle.branch")
          Text("Begins with what was said up to this message.")
        }
        .disabled(goOn == nil)
      }
      if offers.contains(.save) {
        Button {
          Task { await stage.perform(VaultAct.save(message.id), card: nil) }
        } label: {
          Label("Save this", systemImage: "lock")
          Text("Moves this message to the vault.")
        }
      }
      if offers.contains(.forget) { forget }
    }
    .accessibilityIdentifier("message.\(message.role.rawValue)")
  }

  /// The message itself stays in the talk, and its notice there has the undo.
  @ViewBuilder private var forget: some View {
    Divider()
    Button {
      Task { await stage.perform(MessageAct.forget(message.id, in: message.threadId), card: nil) }
    } label: {
      Label("Forget this", systemImage: "eye.slash")
      Text("No bot finds it again.")
    }
    if stage.catalog.hasSurface(MessageAct.purgeSheet) {
      Button("Delete for good", systemImage: "trash", role: .destructive) {
        Task { await stage.perform(MessageAct.purge(message.id), card: nil) }
      }
    }
  }

  @ViewBuilder private func words(of role: MessageRecord.Role) -> some View {
    switch role {
    case .owner: OwnerBubble(blocks: message.blocks, stage: stage, message: message)
    case .bot: botBlocks
    case .peer: PeerNote(text: message.words)
    default: EventLine(Text(MarkedText.attributed(message.words)))
    }
  }

  private var botBlocks: some View {
    VStack(alignment: .leading, spacing: Space.sender) {
      if !message.words.isEmpty { BotWords(text: message.words) }
      ForEach(files, id: \.blob) { file in
        TalkSide(isOwner: false) { AttachmentView(file: file, stage: stage) }
      }
      ForEach(Array(receipts.enumerated()), id: \.offset) { _, receipt in
        ReceiptView(receipt: receipt, bot: bot, stage: stage)
      }
    }
  }

  private var receipts: [ReceiptBlock] {
    message.blocks.compactMap { if case .receipt(let receipt) = $0 { receipt } else { nil } }
  }

  private var files: [AttachmentBlock] {
    message.blocks.compactMap { if case .attachment(let file) = $0 { file } else { nil } }
  }
}

/// What another bot said to this one. The message does not say which, so the mark of the app stands before it.
private struct PeerNote: View {
  let text: String

  var body: some View {
    TalkSide(isOwner: false) {
      Bubble(from: .bot) {
        HStack(alignment: .top, spacing: Space.s) {
          // The picture is hidden from who listens, so the words are on something of their own in its place.
          Avatar(.app, size: Size.Avatar.inline)
            .overlay {
              Color.clear.accessibilityElement().accessibilityLabel("From another bot")
            }
          MarkdownView(text)
        }
      }
    }
  }
}

/// A message that is still on this device, with what the owner can do about it.
struct WaitingMessage: View {
  let item: OutboxItem
  let stage: Stage
  let outbox: any Outbox
  let isLive: Bool

  var body: some View {
    VStack(alignment: .trailing, spacing: Space.tight) {
      OwnerBubble(
        blocks: item.blocks, stage: stage, isWaiting: isWaiting,
        isSending: isWaiting && words == nil
      )
      .contextMenu {
        Button("Copy", systemImage: "doc.on.doc") {
          Compat.copy(MarkedText.words(of: item.blocks))
        }
      }
      if let words {
        FootLine(Text(verbatim: words), isDanger: isStuck, id: "message.state") {
          if isStuck {
            // The same words would be refused again. A long press on the message copies them.
            if item.maxBytes == nil {
              FootButton("Send again", id: "message.resend") {
                act { try await outbox.resend(item.id) }
              }
            }
            FootButton("Delete", id: "message.delete") {
              act { try await outbox.discard(item.id) }
            }
          }
        }
        .padding(.horizontal, Space.l)
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func act(_ work: @escaping () async throws -> Void) {
    Task { do { try await work() } catch { stage.problem = Words.problem(error) } }
  }

  private var isWaiting: Bool { item.state != .accepted }

  private var isStuck: Bool { [.expired, .refused, .held].contains(item.state) }

  /// Nothing while it is on its way: the pale bubble says that.
  private var words: String? {
    switch item.state {
    case .queued, .sending: isLive ? nil : "Waiting to send"
    case .accepted: nil
    case .expired, .kept: "Not sent"
    case .held: "From before you paired again"
    case .refused:
      item.maxBytes.map(Words.tooLong) ?? item.lastError.map(Words.refusal) ?? "Not taken"
    }
  }
}

/// What the bot is doing now, where its answer will appear. It is drawn only while the link is live.
struct WorkingLine: View {
  let bot: BotFace
  let run: RunStatus

  var body: some View {
    if let state {
      ProgressLine(bot, state: state, words: Self.words(run))
        .accessibilityIdentifier("thread.working")
    }
  }

  /// Nil where a card in the talk says it already.
  private var state: AvatarState? {
    switch run.needs {
    case .approval, .question, .draftReview, .challenge, .signIn: nil
    case .unlock, .child, .ownerTakeover, .limit, .unknown: .waiting
    // It has only been heard. The avatar in the header looks up.
    case nil: run.state == .queued ? nil : .working
    }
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
    case .limit: return limit(run)
    case .unknown, nil: break
    }
    if run.state == .queued { return "Starts soon" }
    return run.progress.map { MarkedText.hasMarks($0) ? "Working" : $0 } ?? "Thinking"
  }

  /// Long work waits for more than money. These are the reasons that the daemon gives.
  private static func limit(_ run: RunStatus) -> String {
    switch run.reason {
    case "provider":
      let time = run.until.map { Date(millis: $0).formatted(date: .omitted, time: .shortened) }
      return time.map { "Waits for its model and goes on at \($0)" }
        ?? "Waits for its model and goes on by itself"
    case "deadline": return "Its time is over. It waits for you"
    case "no_progress": return "Got no further. It waits for you"
    case "paused": return "Waits until its standing order goes on"
    case "mandate": return "Its standing order has ended. It waits for you"
    default: return "A spending limit is reached. It waits for you"
    }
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
