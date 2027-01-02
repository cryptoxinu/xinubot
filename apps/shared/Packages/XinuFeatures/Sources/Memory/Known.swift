import Foundation
import Look
import XinuCards
import XinuProtocol

/// One thing that is known, as `daemon/src/memory/sheet.ts` tells the owner of it: also what is over, and what was
/// forgotten and can come back.
struct KnownThing: Decodable, Sendable, Equatable, Identifiable {
  let ref: String
  let kind: String
  /// "owner", or the name of who or what it is about.
  let subject: String
  let predicate: String
  var value: String
  var reason: String?
  /// A day, of a promise.
  var due: String?
  var open: Bool?
  /// Every space, one space, one bot in a space, or one thread.
  var scope: String
  var since: Millis
  var origin: String
  /// The message, or what else it comes from.
  var source: String
  /// The bots that are shown it. Nil: every bot in its scope.
  var knownTo: [Slug]?
  var unsure: Bool
  var closed: Bool?
  var until: Millis?
  var forgotten: Bool?
  var tombstoneId: TombstoneId?
  var vaultRef: String?
  /// The thread of the message that it comes from.
  var threadId: ThreadId?

  var id: String { ref }
  var isForgotten: Bool { forgotten == true }
  var isOver: Bool { closed == true }
  /// Only what is in force, and is no secret, has a value that can be put right.
  var canBeCorrected: Bool { !isForgotten && !isOver && vaultRef == nil }
  /// Only what belongs to a space has a list of bots.
  var hasAudience: Bool { !isForgotten && !isOver && scope.hasPrefix("space:") }
  /// The bot that alone has it, of a scope like "bot:poppy@personal".
  var ownerBot: Slug? {
    guard scope.hasPrefix("bot:") else { return nil }
    return scope.dropFirst(4).split(separator: "@").first.map(String.init)
  }
}

/// A line of another part of the Mac, such as a name in the house, with the call that takes it back.
struct KnownLine: Decodable, Sendable, Equatable, Identifiable {
  struct Undo: Decodable, Sendable, Equatable {
    let route: String
    let body: JSONObject
  }
  let id: String
  let text: String
  let at: Millis
  let undo: Undo
}

/// A piece of a talk in which the searched words were said.
struct SaidThere: Decodable, Sendable, Equatable, Identifiable {
  let ref: String
  let threadId: ThreadId
  let bot: Slug
  let title: String
  let text: String
  let at: Millis
  var id: String { ref }
}

/// A conversation with an earlier assistant, or the piece of it that a search has found.
struct EarlierTalk: Decodable, Sendable, Equatable, Identifiable {
  struct Line: Decodable, Sendable, Equatable, Identifiable {
    let ref: String
    /// "owner", or "assistant".
    let who: String
    let text: String
    /// Nil where the old assistant had not written it down.
    let at: Millis?
    var id: String { ref }
    var isOwners: Bool { who == "owner" }
  }
  let ref: String
  var said: [Line]
  /// Where the next page begins.
  var next: String?
  var id: String { ref }
}

/// How many of them a space has, and the imports that brought them.
struct EarlierTalks: Decodable, Sendable, Equatable {
  let count: Int
  let imports: [String]
  let from: Millis?
  let to: Millis?
}

/// An earlier assistant that came over, and that can still be taken back whole.
struct BroughtOver: Decodable, Sendable, Equatable, Identifiable {
  let id: String
  let at: Millis
}

/// What `GET /memory/search` answers, with words to look for and without.
struct KnownAnswer: Decodable, Sendable {
  var items: [KnownThing]?
  var lines: [KnownLine]?
  /// Where the next page begins.
  var next: String?
  var known: [KnownThing]?
  var said: [SaidThere]?
  var earlier: [EarlierTalk]?
  var oldChats: EarlierTalks?
  var imports: [BroughtOver]?
}

/// A thing that is known, in words.
struct KnownWords: Equatable {
  /// "Allergic to peanuts", "Birthday: 27 December", "Orla Quist, role: potter".
  let sentence: String
  /// Where it comes from and since when, who knows it, and what has become of it.
  let line: String

  init(_ thing: KnownThing, bots: [BotFace], now: Date) {
    sentence = Self.about(thing)
    let mark: String? =
      if thing.isForgotten {
        "Forgotten. No bot is told this."
      } else if thing.isOver {
        thing.until.map { "This ended \(TaskWords.day($0, now: now))." } ?? "This is over."
      } else if thing.open == false {
        "This is done."
      } else {
        thing.due.map { "Due \(Self.due($0, now))." }
      }
    let isNow = !thing.isForgotten && !thing.isOver
    line = [
      mark, "\(Self.source(thing)) \(TaskWords.day(thing.since, now: now)).",
      isNow ? Self.audience(thing, bots) : nil,
      isNow && thing.unsure ? "It may not be right." : nil,
      thing.vaultRef == nil ? nil : "The value itself is in the vault.",
    ].compactMap(\.self).joined(separator: " ")
  }

  /// What stands before the value, also while the owner puts it right.
  static func before(_ thing: KnownThing) -> String {
    // A sentence that is kept as it was written has this in the place of what it is about.
    let what = thing.predicate == "said" ? "" : thing.predicate
    let flows = leading.contains(what.split(separator: " ").last.map(String.init) ?? "")
    let name = thing.subject == "owner" ? nil : thing.subject
    if what.isEmpty { return name.map { "\($0):" } ?? "" }
    guard flows else { return "\(name.map { "\($0), \(what)" } ?? capital(what)):" }
    return name.map { "\($0): \(what)" } ?? capital(what)
  }

  /// The last word of what flows into its value: "allergic to", "lives in", "drives".
  private static let leading: Set = [
    "to", "at", "in", "with", "drives", "owns", "uses", "dislikes",
  ]

  private static func about(_ thing: KnownThing) -> String {
    let before = before(thing)
    return before.isEmpty ? capital(thing.value) : "\(before) \(thing.value)"
  }

  private static func capital(_ words: String) -> String {
    words.prefix(1).uppercased() + words.dropFirst()
  }

  private static func source(_ thing: KnownThing) -> String {
    if thing.source.hasPrefix("op:") { return "You wrote it here" }
    if thing.source.hasPrefix("prp_") { return "You agreed to it" }
    return switch thing.origin {
    case "owner": "You said so"
    case "agent": "A bot noted it"
    case "imported": "It came with an import"
    case "untrusted": "It came from outside, such as a mail or a website,"
    default: "Xinu Bot noted it"
    }
  }

  static func audience(_ thing: KnownThing, _ bots: [BotFace]) -> String {
    let name = { (slug: Slug) in bots.first { $0.slug == slug }?.name ?? Words.space(slug) }
    if let only = thing.ownerBot { return "Only \(name(only)) knows it." }
    if thing.scope.hasPrefix("thread:") { return "It is known in that one chat only." }
    if thing.scope == "owner" { return "All your bots know it, in every space." }
    guard let some = thing.knownTo else { return "All bots here know it." }
    if some.isEmpty { return "No bot knows it." }
    return some.count == 1
      ? "Only \(name(some[0])) knows it."
      : "\(some.map(name).formatted(.list(type: .and))) know it."
  }

  /// "2026-12-27" as people say it. Anything else stays as it was said.
  private static func due(_ day: String, _ now: Date) -> String {
    let style = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
    guard let date = try? Date(day, strategy: style) else { return day }
    return TaskWords.day(date.millis, now: now)
  }
}
