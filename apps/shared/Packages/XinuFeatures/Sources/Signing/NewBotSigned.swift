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
      let word =
        known[tool.split(separator: ".").first.map(String.init) ?? tool]
        ?? (tool.hasPrefix(connection)
          ? "the connection “\(tool.dropFirst(connection.count))”" : "“\(tool)”")
      if !words.contains(word) { words.append(word) }
    }
    return words.isEmpty ? "Nothing yet" : list(words.enumerated().map { $0 == 0 ? big($1) : $1 })
  }

  /// Each has to be switched on with a signature of its own.
  static func routines(_ names: [String]) -> String {
    big(list(names.map { "“\($0)”" })) + ", switched off"
  }

  /// "This bot also brings 1 memory and 1 note." Nil when it brings nothing.
  static func also(_ bot: NewBotText) -> String? {
    let kinds: [(NewBotText.Brought.Kind, String, String)] = [
      (.memory, "memory", "memories"), (.note, "note", "notes"),
      (.skill, "way of doing something", "ways of doing something"), (.file, "file", "files"),
    ]
    let words = kinds.compactMap { kind, one, many -> String? in
      let count = bot.brings.count(where: { $0.kind == kind })
      return count == 0 ? nil : "\(count) \(count == 1 ? one : many)"
    }
    return words.isEmpty ? nil : "This bot also brings \(list(words))."
  }

  static func name(_ brought: NewBotText.Brought) -> String {
    switch brought.kind {
    case .memory: "What it knows already, for \(Words.space(brought.name))"
    case .note: "A note: \(brought.name)"
    case .skill: "How it does something: \(brought.name)"
    case .file: fileName(brought.name)
    }
  }

  private static func fileName(_ path: String) -> String {
    let parts = path.split(separator: "/", maxSplits: 2)
    guard parts.count == 3, parts[0] == "skills" else { return "A file: \(path)" }
    return "A file for “\(parts[1])”: \(parts[2])"
  }

  private static let connection = "mcp:"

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
  var picture: Image?
  @State private var missing = false
  @ScaledMetric(relativeTo: .body) private var grown = Size.Avatar.sheet

  private var pictureStatus: Text {
    if picture != nil { return Text("Verified") }
    return missing ? Text("Unavailable") : Text("Preview")
  }

  var body: some View {
    let face = BotFace(
      slug: bot.slug, name: bot.name, shape: bot.shape, colour: bot.colour, picture: bot.picture)
    Facts {
      SignedFact("Name", bot.name, bot: bot.picture == nil ? face : nil)
      if bot.picture != nil {
        FactRow(Text("Picture")) {
          if let picture {
            let side = min(grown, Size.Avatar.sheet * 1.5)
            AvatarFigure(face, state: .idle, picture: picture)
              .frame(width: side, height: side)
              .accessibilityHidden(true)
          } else {
            Avatar(face, size: Size.Avatar.sheet, pictureMissing: $missing)
            if missing { Text("Picture unavailable") }
          }
        }
        .accessibilityLabel("Picture")
        .accessibilityValue(pictureStatus)
        .accessibilityIdentifier("new_bot.picture")
      }
      if let role = bot.role { SignedFact("What it is", role) }
      SignedFact("Works in", NewBotWords.spaces(bot.spaces))
      SignedFact("May ask to use", NewBotWords.tools(bot.tools))
      if !bot.routines.isEmpty { SignedFact("Routines", NewBotWords.routines(bot.routines)) }
      if !bot.settings.isEmpty {
        SignedFact("Its own settings", bot.settings.joined(separator: "\n"))
      }
    }
  }
}

/// One text of its folder, letter by letter: all that it is told to be, or what it brings.
struct NewBotPassage: View {
  let title: String
  let text: String
  let id: String

  init(title: String, text: String, id: String) {
    (self.title, self.text, self.id) = (title, text, id)
  }
  init(job: String) { (title, text, id) = ("What it is told", job, "new_bot.job") }
  init(talk: [String]) {
    title = "What you said of it, and what is only assumed"
    (text, id) = (talk.joined(separator: "\n"), "new_bot.talk")
  }
  init(_ brought: NewBotText.Brought) {
    (title, text, id) = (NewBotWords.name(brought), brought.text, "new_bot.brings")
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(title)).exactly().font(Letters.second)
        .foregroundStyle(Tint.text2).accessibilityAddTraits(.isHeader)
      Text(MarkedText.attributed(text)).font(Letters.message).exactly().foregroundStyle(Tint.ink)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.l).padding(.vertical, Space.card).ground(.bubble)
        .accessibilityIdentifier(id)
    }
    .padding(.top, Space.l)
  }
}

/// The text of a suggestion wherever it is asked: a new bot in plain words, and every other change whole.
struct ProposalText: View {
  let text: String
  init(_ text: String) { self.text = text }

  var body: some View {
    if NewBotText.begins(text), let bot = NewBotText(text) {
      VStack(alignment: .leading, spacing: 0) {
        NewBotFacts(bot: bot)
        if !bot.talk.isEmpty { NewBotPassage(talk: bot.talk) }
        NewBotPassage(job: bot.job)
        if let also = NewBotWords.also(bot) {
          Text(verbatim: "\(also) You read it before you sign.").font(Letters.second)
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
  var picture: Image?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      SheetQuestion(question: "\(NewBotWords.act)?")
      Text("Your rules hold for it as for every bot. It has no permissions of its own yet.")
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
      NewBotFacts(bot: bot, picture: picture).padding(.top, Space.l)
      if !bot.talk.isEmpty { NewBotPassage(talk: bot.talk) }
      NewBotPassage(job: bot.job)
      if let also = NewBotWords.also(bot) {
        SheetWarning(marked: "\(also) Read all of it below.")
        // None of it is behind a tap, for nothing else tells it.
        ForEach(Array(bot.brings.enumerated()), id: \.offset) { _, one in NewBotPassage(one) }
      }
      TechnicalDetails(id: "signing.exact") { DiffView(diff: change) }
    }
  }
}
