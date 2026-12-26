import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// A new bot in words that anybody knows. All of them come out of the text that gets signed.
enum NewBotWords {
  static let button = "Make it"
  static let act = "Make this bot"

  /// "Personal and Work".
  static func spaces(_ all: [Slug]) -> String { list(all.map(Words.space)) }

  /// What it may ask to use. A tool that has no words of ours keeps its own name.
  static func tools(_ all: [String]) -> String {
    var words: [String] = []
    for tool in all {
      let word = known[tool.split(separator: ".").first.map(String.init) ?? tool] ?? "“\(tool)”"
      if !words.contains(word) { words.append(word) }
    }
    return words.isEmpty ? "Nothing yet" : list(words.enumerated().map { $0 == 0 ? big($1) : $1 })
  }

  static func routines(_ count: Int) -> String { "\(count), switched off" }

  private static let known = [
    "browser": "a web browser", "calendar": "your calendar", "draft_message": "drafts of messages",
    "files_write": "files that it writes", "mail": "your mail", "reminders": "your reminders",
    "schedule": "routines of its own", "slack": "Slack", "bot_admin": "making and changing bots",
  ]

  private static func big(_ word: String) -> String {
    word.prefix(1).uppercased() + word.dropFirst()
  }

  private static func list(_ words: [String]) -> String {
    words.formatted(.list(type: .and).locale(Locale(identifier: "en")))
  }
}

struct NewBotFacts: View {
  let bot: NewBotText

  var body: some View {
    Facts {
      SignedFact(
        "Name", bot.name,
        bot: BotFace(slug: bot.slug, name: bot.name, shape: bot.shape, colour: bot.colour))
      SignedFact("Works in", NewBotWords.spaces(bot.spaces))
      SignedFact("May ask to use", NewBotWords.tools(bot.tools))
      if bot.routines > 0 { SignedFact("Routines", NewBotWords.routines(bot.routines)) }
    }
  }
}

/// All that it is told to be, letter by letter.
private struct NewBotJob: View {
  let job: String

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("What it is told").font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      Text(MarkedText.attributed(job)).font(Letters.message).exactly().foregroundStyle(Tint.ink)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.l).padding(.vertical, Space.card).ground(.bubble)
        .accessibilityIdentifier("new_bot.job")
    }
    .padding(.top, Space.l)
  }
}

/// The text of a suggestion wherever it is asked: a new bot in plain words, and every other change line by line.
struct ProposalText: View {
  let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    if NewBotText.begins(text), let bot = NewBotText(text) {
      VStack(alignment: .leading, spacing: 0) {
        NewBotFacts(bot: bot)
        NewBotJob(job: bot.job)
        if bot.hasMore {
          Text("It brings more files. You see them before you sign.").font(Letters.second)
            .foregroundStyle(Tint.text2).padding(.top, Space.m)
        }
      }
    } else {
      WholeChange(text: text)
    }
  }
}

/// The page of the signing sheet for a new bot.
struct NewBotToSign: View {
  let bot: NewBotText
  let change: String
  @State private var showsText: Bool

  init(bot: NewBotText, change: String) {
    self.bot = bot
    self.change = change
    // What the words above do not tell is never behind a tap.
    _showsText = State(initialValue: bot.hasMore)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      SheetQuestion(question: "\(NewBotWords.act)?")
      Text("Your rules hold for it as for every bot. It has no permissions of its own yet.")
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
      NewBotFacts(bot: bot).padding(.top, Space.l)
      NewBotJob(job: bot.job)
      if bot.hasMore {
        SheetWarning("This bot brings more than what stands above. Read all of it below.")
      } else {
        QuietAction(
          to: Text(showsText ? "Hide what is written" : "Show exactly what is written"),
          id: "signing.exact"
        ) { showsText.toggle() }
        .frame(minHeight: Size.touch).padding(.top, Space.s)
      }
      if showsText { DiffView(diff: change).padding(.top, Space.s) }
    }
  }
}
