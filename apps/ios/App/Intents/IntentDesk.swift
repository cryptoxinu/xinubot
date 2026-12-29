#if SURFACES
  import Foundation
  import UIKit
  import XinuCards
  import XinuProtocol
  import XinuSync

  /// What Siri, a shortcut and the action button can ask of the app. They write to a bot and nothing more: no card is
  /// answered here and nothing is signed, whatever the words say.
  @MainActor
  final class IntentDesk {
    private let client: Client
    private let shares: ShareDesk?
    private let isUnlocked: @MainActor () -> Bool

    /// `isUnlocked`: the files of the app can be read, which they cannot from soon after the phone was locked.
    /// `shares` takes words for which there is no talk yet.
    init(
      client: Client, shares: ShareDesk? = nil,
      isUnlocked: @escaping @MainActor () -> Bool = {
        UIApplication.shared.isProtectedDataAvailable
      }
    ) {
      self.client = client
      self.shares = shares
      self.isUnlocked = isUnlocked
    }

    func bots() async -> [BotRecord] { isUnlocked() ? await client.bots() : [] }

    /// `quoted`: what a step before handed over, such as a page or a mail. It is no order of the owner.
    func ask(_ words: TextBlock, quoted: String?, of bot: Slug?, isHanded: Bool) async -> AskReply {
      var blocks: [MessageBlock] = [.text(words)]
      if let quoted, !quoted.isEmpty {
        blocks.append(.text(TextBlock(text: quoted, inputKind: .quoted)))
      }
      do {
        let asked = try await client.ask(blocks, of: bot, isHanded: isHanded)
        if asked == .noTalk, shares?.keep(words.text, quoted: quoted, for: bot) == true {
          return .kept
        }
        // The phone may have been locked while the bot was at work.
        return AskReply(asked, isUnlocked: isUnlocked())
      } catch WorkspaceError.messageTooLong {
        return AskReply(words: "This is too long for one message. Nothing was sent.")
      } catch {
        return AskReply(words: "This did not work. Open Xinu Bot to see what was kept.")
      }
    }

    /// Shows the talk with these words in its field, and below them what a step before handed over, marked as such.
    /// Without a talk the app keeps them and asks where they go. False: neither can be done.
    func write(_ words: String, quoted: String?, to bot: Slug?) async -> Bool {
      if let link = try? await client.capture(words, quoted: quoted, for: bot) {
        client.destination = link
        return true
      }
      guard !(words + (quoted ?? "")).isEmpty, let shares,
        shares.keep(words, quoted: quoted, for: bot)
      else { return false }
      await shares.look()
      return true
    }

    func open(_ link: AppLink) { client.destination = link }
  }

  /// What the system says and shows for an answer.
  struct AskReply: Equatable, Sendable {
    /// Spoken aloud, and shown over whatever is on the screen.
    let words: String
    /// For the next step of a shortcut. Only what the bot has said.
    var answer: String?
    /// Where the owner has to go on.
    var link: AppLink?
  }

  extension AskReply {
    /// More than this nobody listens to. The whole of it is in the talk.
    static let longest = 700

    /// There is no talk for the words yet. They wait where shared things wait.
    static let kept = AskReply(
      words:
        "Your Mac cannot be reached now. Your words are kept. Open Xinu Bot later to send them.")

    init(_ asked: Asked, isUnlocked: Bool) {
      switch asked {
      case .said where !isUnlocked:
        self.init(words: "The answer is in Xinu Bot. Unlock your iPhone to read it.")
      case .said(let text, _):
        let plain = Self.plain(text)
        let isCut = plain.count > Self.longest
        self.init(
          words: isCut ? "\(plain.prefix(Self.longest))… The rest is in Xinu Bot." : plain,
          answer: plain)
      case .needsOwner(let link):
        self.init(words: "Your bot needs you for this. It waits in Xinu Bot.", link: link)
      case .toSend(let thread):
        self.init(words: "It is not sent yet. Tap Send in Xinu Bot.", link: .thread(thread))
      case .going:
        self.init(words: "Your bot is still at it. The answer will be in Xinu Bot.")
      case .waits:
        self.init(
          words: "Your Mac cannot be reached now. Your words are kept, and go when it can.")
      case .ended:
        self.init(words: "Your bot has ended this without an answer. Xinu Bot says more.")
      case .refused:
        self.init(
          words: "Your Mac did not take this. Your words are still in the talk in Xinu Bot.")
      case .noTalk:
        self.init(words: "Your Mac cannot be reached now, and nothing was sent.")
      case .noBot:
        self.init(words: "This bot is not on this iPhone.")
      case .unpaired:
        self.init(words: "This iPhone is not paired with your Mac yet. Open Xinu Bot to do that.")
      }
    }

    /// Without the signs of Markdown, which would be read aloud.
    static func plain(_ text: String) -> String {
      Markdown.blocks(text).compactMap { block -> String? in
        switch block {
        case .paragraph(let words), .heading(_, let words), .item(_, _, let words),
          .quote(let words):
          String(Markdown.inline(words).characters)
        case .code: "There is code in it."
        case .table: "There is a table in it."
        case .rule: nil
        }
      }.joined(separator: "\n")
    }
  }
#endif
