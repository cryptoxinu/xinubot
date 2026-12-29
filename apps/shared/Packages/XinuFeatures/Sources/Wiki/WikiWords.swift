import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// The wiki in the owner's words.
enum WikiWords {
  /// The kinds that the owner makes alone, by a word or by a tap.
  static let own: [WikiKind] = [.said, .added, .found]
  static let first: [WikiKind] = [.mail] + own
  static let feeds: [WikiKind] = [.mail, .slack, .telegram, .text, .event]

  /// After "Kept from".
  static func from(_ kinds: [WikiKind]) -> String {
    let read = feeds.filter(kinds.contains).map(name)
    let all = read + (own.contains(where: kinds.contains) ? ["what you tell it"] : [])
    return all.isEmpty ? "nothing" : all.formatted(.list(type: .and).locale(english))
  }

  static func name(_ kind: WikiKind) -> String {
    switch kind {
    case .mail: "mail"
    case .slack: "Slack"
    case .telegram: "Telegram"
    case .text: "texts"
    case .event: "the calendar"
    case .said: "what you say to your bots"
    case .added: "files and web pages you add"
    case .found: "answers of bots you add"
    case .unknown(let name): name
    }
  }

  /// The kinds after a tap on one of them.
  static func turned(_ kind: WikiKind, in kinds: [WikiKind]) -> [WikiKind] {
    kinds.contains(kind) ? kinds.filter { $0 != kind } : kinds + [kind]
  }

  static func kind(_ kind: WikiPageKind) -> String {
    switch kind {
    case .person: "Person"
    case .company: "Company"
    case .project: "Project"
    case .unknown: "Page"
    }
  }

  /// "8 lines, written yesterday"
  static func line(_ row: WikiRow, now: Date) -> String {
    guard row.lines > 0 else { return "Nothing on it yet" }
    let lines = row.lines == 1 ? "1 line" : "\(row.lines) lines"
    return row.writtenAt.map { "\(lines), \(written($0, now: now))" } ?? lines
  }

  /// "written today", "written on 3 May"
  static func written(_ at: Millis, now: Date) -> String {
    "written \(TaskWords.day(at, now: now))"
  }

  /// What a night has before it, and what it could not do. Nil: all that came is worked in.
  static func night(_ night: WikiNight) -> String? {
    var said: [String] = []
    if night.waiting > 0 {
      let what = night.waiting == 1 ? "1 source waits" : "\(night.waiting) sources wait"
      said.append(
        night.nights > 1 ? "\(what), for about \(night.nights) nights." : "\(what) for tonight.")
    }
    if night.failed > 0 {
      said.append(
        night.failed == 1
          ? "1 source could not be worked in." : "\(night.failed) sources could not be worked in.")
    }
    return said.isEmpty ? nil : said.joined(separator: " ")
  }

  /// "Mail from Kim Ash, 3 May"
  static func source(_ row: WikiSourceRow, now: Date) -> String {
    "\(origin(row.kind, title: row.title, by: row.by)), \(Words.when(Date(millis: row.at), now: now))"
  }

  static func origin(_ kind: WikiKind, title: String?, by: String?) -> String {
    switch kind {
    case .mail: by.map { "Mail from \($0)" } ?? "Your mail"
    case .slack: by.map { "\($0) on Slack" } ?? "You on Slack"
    case .telegram: by.map { "\($0) on Telegram" } ?? "You on Telegram"
    case .text: by.map { "Text from \($0)" } ?? "Your text"
    case .event: title.map { "“\($0)” in your calendar" } ?? "An event in your calendar"
    case .said: "You said it to a bot"
    case .added: title ?? "Added by you"
    case .found: by.map { "Found by \($0)" } ?? "Found by a bot"
    case .unknown: title ?? "A source"
    }
  }

  /// Which one it was, without anything that it said: "A mail of 3 May".
  static func forgotten(_ one: WikiForgotten, now: Date) -> String {
    let what =
      switch one.kind {
      case .mail: "A mail"
      case .slack: "Something from Slack"
      case .telegram: "Something from Telegram"
      case .text: "A text"
      case .event: "An event"
      case .said: "Something you said"
      case .added: "Something you added"
      case .found: "An answer of a bot"
      case .unknown: "A source"
      }
    return "\(what), \(Words.when(Date(millis: one.at), now: now))"
  }

  /// Under a line: whose words it is.
  static func under(_ line: WikiLine) -> String? {
    var said: [String] = []
    if line.byOwner {
      said.append("You wrote this")
    } else if let who = line.said {
      said.append(who.prefix(1).uppercased() + who.dropFirst())
    }
    if line.contested == true { said.append("A later source says otherwise") }
    return said.isEmpty ? nil : said.map { "\($0)." }.joined(separator: " ")
  }

  /// "working with them" is how the Mac calls the part.
  static func section(_ name: String) -> String {
    name == "open" ? "Still open" : name.prefix(1).uppercased() + name.dropFirst()
  }

  /// The parts of a page in the order in which the Mac gives their lines.
  static func parts(_ lines: [WikiLine]) -> [(name: String, lines: [WikiLine])] {
    var parts: [(name: String, lines: [WikiLine])] = []
    for line in lines {
      if parts.last?.name == line.section {
        parts[parts.count - 1].lines.append(line)
      } else {
        parts.append((line.section, [line]))
      }
    }
    return parts
  }

  /// Nobody types the beginning of an address.
  static func address(_ words: String) -> String {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    return words.contains("://") ? words : "https://\(words)"
  }

  /// After something was added. Nil: it stands where the owner added it.
  static func note(_ state: WikiSourceAnswer.State, onPage: Bool) -> String? {
    switch state {
    case .present where onPage: "It is there. The next night works it into the page."
    case .present: "It is there, and lies on no page yet. Open it to put it on one."
    case .fetching: "Your Mac opens the page now. If it cannot be read, you hear of it."
    case .refused, .gone: "It could not be read, so nothing was added."
    case .blocked: "You had this forgotten, so it was not added again."
    case .unknown: "Your Mac took it. Look on the page for what became of it."
    }
  }

  /// Only the Mac knows what is wrong with a name, a line or an address, and it says so in plain words.
  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error,
      [.invalidArgument, .conflict, .unsupported, .policyBlocked].contains(body.code),
      let first = body.message.first, !MarkedText.hasMarks(body.message)
    else { return Words.problem(error) }
    let end = [".", "?", "!"].contains { body.message.hasSuffix($0) } ? "" : "."
    return first.uppercased() + body.message.dropFirst() + end
  }

  /// A page of that name was forgotten, and this takes it back.
  static func undo(_ error: any Error) -> TombstoneId? {
    guard case DaemonError.refused(let body) = error, case .string(let id)? = body.details?["undo"]
    else { return nil }
    return id
  }

  private static let english = Locale(identifier: "en_GB")
}
