import CoreTransferable
import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuSync

/// The words around a bot that goes to somebody else, or comes from them.
enum SharedBotWords {
  static let promise = "No accounts, passwords, or memory included"

  /// The link stands alone in its line, so that every app finds where it ends. Who cannot tap it pastes the whole message.
  static func message(name: String, link: String) -> String {
    "\(name), a bot for Xinu Bot. Open this link, or copy this message and choose New bot, then Add a shared bot.\n\(link)"
  }

  static func problem(_ error: any Error) -> String {
    switch error {
    case SharedBotFile.Problem.tooLarge: tooLarge
    case SharedBotFile.Problem.unreadable: "This file cannot be read. Ask for it again."
    case DaemonError.refused(let body): body.sharedBot.flatMap(why) ?? Words.problem(error)
    default: Words.problem(error)
    }
  }

  private static let tooLarge = "This is too large for a shared bot."

  /// By the reason that the Mac gives. Nil for one that this app does not know.
  private static func why(_ reason: String) -> String? {
    switch reason {
    case "no_link": "There is no shared bot in this. Copy the whole link or message and try again."
    case "many_links": "There is more than one shared bot in this. Copy only one link."
    case "newer": "This bot comes from a newer Xinu Bot. Update yours to add it."
    case "damaged": "This did not arrive whole. Ask for it again."
    case "too_large": tooLarge
    case "malformed": "This is no shared bot that can be added."
    case "secret": "This holds something that looks like a password or a key, so it is not added."
    case "nothing_to_share":
      "There is nothing to share yet. Write what this bot does under “How it works”."
    default: nil
    }
  }
}

extension ErrorBody {
  fileprivate var sharedBot: String? {
    if case .string(let reason)? = details?["reason"] { reason } else { nil }
  }
}

extension UTType {
  /// A whole bot in one file, for somebody else.
  static let sharedBot = UTType(
    exportedAs: "dev.example.xinubot.bot", conformingTo: .json)
}

/// A bot on its way to somebody else as a file.
struct SharedBotDocument: Transferable, Sendable {
  let name: String
  let text: String

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(exportedContentType: .sharedBot) { Data($0.text.utf8) }
      .suggestedFileName { $0.name }
  }
}

/// All that a shared bot holds, letter by letter: the same before it goes and before it is added.
struct SharedBotDetails: View {
  let bot: SharedBot

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      Facts {
        SignedFact("May ask to use", NewBotWords.tools(bot.tools))
        if let model = bot.model { SignedFact("Was used with", model) }
      }
      NewBotPassage(title: "What it is told", text: bot.instructions, id: "shared_bot.job")
      if !bot.starters.isEmpty {
        NewBotPassage(
          title: "What to ask it first", text: bot.starters.joined(separator: "\n"),
          id: "shared_bot.starters")
      }
      ForEach(Array(bot.skills.enumerated()), id: \.offset) { _, skill in
        NewBotPassage(
          title: "\(TaskWords.learnt), off at first: \(skill.name)", text: skill.text,
          id: "shared_bot.skill")
      }
      ForEach(Array(bot.routines.enumerated()), id: \.offset) { _, routine in
        NewBotPassage(
          title: "Routine, paused at first: \(routine.name)",
          text: "\(routine.when)\n\n\(routine.prompt)", id: "shared_bot.routine")
      }
    }
    .padding(.horizontal, Space.page)
  }
}

extension SharedBot {
  /// It has no place in the list, so no name of ours stands for it.
  var face: BotFace { BotFace(slug: "", name: name, shape: look.shape, colour: look.colour) }
}
