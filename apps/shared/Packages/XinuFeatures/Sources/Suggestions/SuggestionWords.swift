import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What the app says about a thing that waits for the owner's yes.
enum SuggestionWords {
  static let restWaits =
    "The rest of it gives the bot more than it had. It waits in Rules for your signature."

  /// What is asked, with the name of the thing as people say it and never its path.
  static func question(_ proposal: ProposalRecord, name: (Slug) -> String) -> String {
    let bot = place(proposal, "bots").map(name)
    switch proposal.kind {
    case .fact: return isForgetting(proposal) ? "Forget this?" : "Remember this?"
    case .memoryFile: return "Change the notes of \(bot ?? "a bot")?"
    case .soul: return "Change who \(bot ?? "a bot") is?"
    case .skill: return "Change what \(bot ?? "your bots") can do?"
    case .voiceRule: return "Change how the voice “\(voice(proposal))” writes?"
    case .audience: return "Who is this to you?"
    case .exemplar: return "Did you write these the way “\(voice(proposal))” should sound?"
    case .rule: return "Change a rule?"
    case .automation: return "Let this run by itself?"
    case .bot: return "Change what \(bot ?? "a bot") may do?"
    case .recipe: return "Add this bot?"
    case .trackerField: return "Change this list?"
    case .homeEdit: return "Take over what was changed on disk?"
    case .extension: return "Install this plug-in?"
    case .unknown: return "Is this change right?"
    }
  }

  /// "Allergic to", for a fact.
  static func about(_ proposal: ProposalRecord) -> String? {
    guard proposal.kind == .fact, let target = target(proposal),
      case .string(let subject)? = target["subject"],
      case .string(let predicate)? = target["predicate"]
    else { return nil }
    let words = predicate.replacing("_", with: " ")
    if words == "said" { return subject == "owner" ? nil : subject }
    let all = subject == "owner" ? words : "\(subject), \(words)"
    return all.prefix(1).uppercased() + all.dropFirst()
  }

  static func date(_ at: Millis, now: Date, _ calendar: Calendar = .current) -> String {
    let date = Date(millis: at)
    let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
    let day = Date.FormatStyle.dateTime.day().month(.wide)
    return date.formatted(isThisYear ? day : day.year())
  }

  static func origin(_ proposal: ProposalRecord, now: Date, name: (Slug) -> String) -> String {
    let when = date(proposal.createdAt, now: now)
    if proposal.kind == .homeEdit || source(proposal, "outside") == .bool(true) {
      return "Changed on disk, \(when)"
    }
    if case .string(let bot)? = source(proposal, "bot") { return "From \(name(bot)), \(when)" }
    switch proposal.origin {
    case .owner: return "From your own words, \(when)"
    case .system: return "From Xinu Bot, \(when)"
    case .imported: return "Brought over from another app, \(when)"
    case .agent, .untrusted, .unknown: return "From a bot, \(when)"
    }
  }

  /// Where words come from that the owner did not write, as far as the daemon names it.
  static func tainted(_ proposal: ProposalRecord, talk: String? = nil) -> String? {
    guard proposal.tainted else { return nil }
    let names = ["url", "title", "server", "from"].compactMap { key -> String? in
      if case .string(let name)? = source(proposal, key) { name } else { nil }
    }
    let start = "Drawn from content you did not write"
    if let name = names.first(where: { !$0.isEmpty }) { return "\(start): \(name)" }
    guard case .string(let id)? = source(proposal, "sourceId"), id.hasPrefix("msg_"),
      id.count >= 10, id.dropFirst(4).allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) })
    else { return "\(start)." }
    if let talk, !talk.isEmpty { return "\(start) in “\(talk)”." }
    return "\(start) in the message ending in \(id.suffix(6))."
  }

  static func thread(_ proposal: ProposalRecord) -> ThreadId? {
    if case .string(let thread)? = source(proposal, "threadId") { thread } else { nil }
  }

  static func reason(_ proposal: ProposalRecord) -> String? {
    if case .string(let reason)? = source(proposal, "reason") { reason } else { nil }
  }

  static func decided(_ answer: ProposalAnswer, task: ProposedTask?) -> String {
    if let task {
      let choices = ProposedTaskWords.answers(task)
      return String(localized: answer.keeps ? choices.yes : choices.no) + "."
    }
    return answer.replaces ? "Replaced." : answer.keeps ? "Kept." : "Declined."
  }

  // MARK: Where a fact belongs

  struct Home: Equatable, Identifiable {
    /// Nil: where it was suggested.
    let scope: String?
    let words: String
    var id: String { scope ?? "" }
  }

  /// The bot that heard it, or every bot of its space. What is known in a whole space can also be known everywhere,
  /// unless it is sensitive.
  static func homes(_ proposal: ProposalRecord, name: (Slug) -> String) -> [Home] {
    guard proposal.kind == .fact, proposal.contradicts == nil, let target = target(proposal),
      case .string(let scope)? = target["scope"], case .string(let space)? = target["space"]
    else { return [] }
    let ofSpace = "every bot in \(Words.space(space))"
    if scope.hasPrefix("space:") {
      let here = Home(scope: nil, words: ofSpace)
      return source(proposal, "sensitive") == .bool(true)
        ? [here] : [here, Home(scope: "owner", words: "every bot")]
    }
    let other = Home(scope: "space:\(space)", words: ofSpace)
    if scope.hasPrefix("bot:") {
      let bot = scope.dropFirst(4).prefix { $0 != "@" }
      return [Home(scope: nil, words: "only \(name(String(bot)))"), other]
    }
    return scope.hasPrefix("thread:") ? [Home(scope: nil, words: "only this talk"), other] : []
  }

  // MARK: Several things in one

  /// One text of the owner, offered as a sample of how they write.
  struct Sample: Equatable, Identifiable {
    let id: String
    let day: String
    var text: String
  }

  static func samples(_ proposal: ProposalRecord) -> [Sample] {
    guard proposal.kind == .exemplar else { return [] }
    return proposal.diff.split(separator: "\n", omittingEmptySubsequences: false)
      .reduce(into: [Sample]()) { all, line in
        if let head = line.wholeMatch(of: /(\S+) \([^,()]+, (\d{4}-\d\d-\d\d)\)/) {
          all.append(Sample(id: String(head.1), day: String(head.2), text: ""))
        } else if !all.isEmpty {
          all[all.count - 1].text += "\(line)\n"
        }
      }
      .map {
        Sample(
          id: $0.id, day: $0.day, text: $0.text.trimmingCharacters(in: .whitespacesAndNewlines))
      }
  }

  /// Who a person can be to the owner.
  static func choices(_ proposal: ProposalRecord) -> [String] {
    guard proposal.kind == .audience, case .array(let all)? = source(proposal, "choices") else {
      return []
    }
    return all.compactMap { if case .string(let choice) = $0 { choice } else { nil } }
  }

  /// "Looks like: colleague", where the daemon could tell.
  static func guess(_ proposal: ProposalRecord) -> String? {
    guard let line = proposal.diff.split(separator: "\n").first(where: { $0.hasPrefix(looks) })
    else { return nil }
    let guess = String(line.dropFirst(looks.count))
    return choices(proposal).contains(guess) ? guess : nil
  }
  private static let looks = "Looks like: "

  // MARK: Reading the record

  private static func isForgetting(_ proposal: ProposalRecord) -> Bool {
    target(proposal)?["forget"] != nil
  }

  private static func target(_ proposal: ProposalRecord) -> JSONObject? {
    guard
      case .object(let target)? = try? JSONDecoder().decode(
        JSONValue.self, from: Data(proposal.target.utf8))
    else { return nil }
    return target
  }

  static func source(_ proposal: ProposalRecord, _ key: String) -> JSONValue? {
    if case .object(let source) = proposal.source { source[key] } else { nil }
  }

  /// The name after a folder: "poppy" in `bots/poppy/SOUL.md`.
  private static func place(_ proposal: ProposalRecord, _ folder: String) -> String? {
    let parts = proposal.target.split(separator: "/").map(String.init)
    guard let index = parts.firstIndex(of: folder), index + 1 < parts.count else { return nil }
    return parts[index + 1]
  }

  private static func voice(_ proposal: ProposalRecord) -> String {
    if case .string(let voice)? = source(proposal, "voice") { return Words.space(voice) }
    return place(proposal, "voices").map(Words.space) ?? "yours"
  }
}
