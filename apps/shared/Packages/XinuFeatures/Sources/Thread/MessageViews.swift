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
        ForEach(Array(TalkPart.parts(of: blocks).enumerated()), id: \.offset) { _, part in
          Group {
            switch part {
            case .words(let block): OwnerText(block: block, message: message, stage: stage)
            case .pictures(let files): PictureStrip(files: files, stage: stage, isOwners: true)
            case .file(let file): FileView(file: file, stage: stage)
            }
          }
          .accessibilityValue(isSending ? Text("Sending") : Text(verbatim: ""))
        }
      }
    }
    .opacity(isWaiting ? Fade.waiting : 1)
  }
}

/// A message as it is drawn: its pictures in one row, any other file for itself.
enum TalkPart: Equatable {
  case words(TextBlock)
  case pictures([ShownFile])
  case file(ShownFile)

  static func parts(of blocks: [MessageBlock]) -> [TalkPart] {
    var parts: [TalkPart] = []
    for block in blocks {
      switch block {
      case .text(let text): parts.append(.words(text))
      case .attachment(let block):
        let file = ShownFile(block)
        if !file.isPicture {
          parts.append(.file(file))
        } else if case .pictures(let before)? = parts.last {
          parts[parts.count - 1] = .pictures(before + [file])
        } else {
          parts.append(.pictures([file]))
        }
      default: break
      }
    }
    return parts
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
      .accessibilityAddTraits([.words, .updatesFrequently])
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
  /// The bot that was called into this talk and says this.
  var guest: BotFace?
  var secondOpinion: (() -> Void)?
  @Environment(\.voice) private var voice

  /// This message is being read aloud.
  private var isRead: Bool { voice?.talk.state == .speaking(messageId: message.id) }

  var body: some View {
    Group {
      if let tap = message.tap {
        // Code wrote it for the owner's tap, so it never looks like the owner's own words.
        EventLine(Text("You tapped \u{201C}\(Text(MarkedText.attributed(tap)))\u{201D}"))
      } else {
        words(of: message.role)
      }
    }
    .overlay {
      if isRead {
        Color.clear.contentShape(.rect).onTapGesture { voice?.talk.stopSpeaking() }
          .accessibilityHidden(true)
      }
    }
    .accessibilityActions {
      if isRead { Button("Stop speaking") { voice?.talk.stopSpeaking() } }
    }
    .contextMenu {
      let offers = MessageOffer.on(message, isEarlier: isEarlier)
      Button("Copy", systemImage: "doc.on.doc") { Compat.copy(message.words) }
      if offers.contains(.quote) {
        Button("Quote", systemImage: "text.quote") { quote(message.words) }
      }
      if offers.contains(.notes) {
        // Bots write nothing in Notes (R-640). The owner saves it there, so nothing here says that it was saved.
        ShareLink(item: message.words) {
          Label("Save in Notes", systemImage: "note.text")
        }
        .accessibilityIdentifier("message.notes")
      }
      if offers.contains(.secondOpinion), let secondOpinion {
        Button("Ask for a second opinion", systemImage: "text.bubble", action: secondOpinion)
          .accessibilityIdentifier("message.secondOpinion")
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
    .partsTogether().accessibilityIdentifier("message.\(message.role.rawValue)")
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
    // The bot of the talk itself, which answered beside its work.
    case .peer where message.guest == bot.slug: BotWords(text: message.words)
    case .peer: PeerNote(text: message.words, guest: guest)
    default: EventLine(Text(MarkedText.attributed(message.words)))
    }
  }

  private var botBlocks: some View {
    VStack(alignment: .leading, spacing: Space.sender) {
      if !message.words.isEmpty { BotWords(text: message.words) }
      ForEach(Array(TalkPart.parts(of: message.blocks).enumerated()), id: \.offset) { _, part in
        switch part {
        case .words: EmptyView()
        case .pictures(let files):
          TalkSide(isOwner: false) { PictureStrip(files: files, stage: stage) }
        case .file(let file): TalkSide(isOwner: false) { FileView(file: file, stage: stage) }
        }
      }
      ForEach(Array(receipts.enumerated()), id: \.offset) { _, receipt in
        ReceiptView(receipt: receipt, bot: bot, stage: stage)
      }
    }
  }

  private var receipts: [ReceiptBlock] {
    message.blocks.compactMap { if case .receipt(let receipt) = $0 { receipt } else { nil } }
  }
}

/// A message that is still on this device, with what the owner can do about it.
struct WaitingMessage: View {
  let item: OutboxItem
  let stage: Stage
  let outbox: any Outbox
  let isLive: Bool
  /// The Mac is made ready for a restart, and this goes out after it.
  var waitsForRestart = false
  /// How far its files are, by digest.
  let shares: UploadShares
  /// The app is closed, and the owner opens it for this message.
  var open: () -> Void = {}
  let takeBack: () -> Void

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
        if item.state == .queued {
          Button("Take back", systemImage: "arrow.uturn.backward", action: takeBack)
          if item.waitsForOwner {
            Button("Delete", systemImage: "trash", role: .destructive) {
              act { try await outbox.discard(item.id) }
            }
          }
        }
      }
      if let words {
        FootLine(Text(verbatim: words), isDanger: isStuck, id: "message.state") {
          if item.state == .queued, item.waitsForOwner {
            FootButton("Open", id: "message.open", action: open)
            FootButton("Send without it", id: "message.unproved") {
              act { try await (stage.host as? Workspace)?.sendUnproved(item.id) }
            }
          }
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
    case .queued where item.waitsForOwner: "Waits until you show that it is you"
    case .queued where waitsForRestart: "Goes out after the restart of your Mac"
    case .queued, .sending: isLive ? Self.progress(item.files, shares.bySha) : "Waiting to send"
    case .accepted: nil
    case .expired, .kept: "Not sent"
    case .held: "From before you paired again"
    case .refused:
      item.maxBytes.map(Words.tooLong) ?? item.lastError.map(Words.refusal) ?? "Not taken"
    }
  }

  /// Nil when nothing of it has to go up first. Only what is being sent now is counted: a picture that is in the
  /// message twice goes once.
  static func progress(_ files: [Sha256], _ shares: [Sha256: Double]) -> String? {
    let all = Set(files)
    let up = all.filter { shares[$0] == 1 }.count
    guard up < all.count else { return nil }
    if all.count > 1 { return "Sending \(up + 1) of \(all.count)" }
    let share = all.first.flatMap { shares[$0] } ?? 0
    return share > 0 ? "Sending, \(Percent.words(part: share))" : "Sending"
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
    case .ownerTakeover: return "Waits until you hand its computer back"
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
    case "budget": return "Little is left of a limit, so it waits for you"
    case "budget_spent": return "A spending limit is reached. It waits for you"
    // The amount is not why, or this device does not know it.
    default: return "It may spend no more for now. It waits for you"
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
