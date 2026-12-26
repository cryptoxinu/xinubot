import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// What a rule of the policy is about, by the id that the daemon gives it, and so where the owner changes it.
enum RuleKind: Equatable {
  /// How far a bot goes by itself, and what it may use.
  case rights
  /// What the owner set for one act.
  case setting
  /// "This Mac only", for a space.
  case search
  /// Full access, and whom it writes to by itself.
  case access
  /// A permission answers it, or one with a wider reach.
  case shares
  /// A "Never" of the owner's.
  case refusal
  /// Nobody can choose here, and why.
  case fixed(String)

  init(_ id: String) {
    self =
      switch id {
      case "mode.ask", "mode.read_only", "mode.run_everything", "bot_permission", "parent_tools":
        .rights
      case "floor.always_ask", "setting.block": .setting
      case "setting.local_only": .search
      // With full access the owner chooses whom bots write to, and that answers these.
      case "ask_first", "unattended_cap", "full_access.asks.new", "floor.first_contact",
        "floor.several_people", "floor.group", "floor.invitation", "floor.text":
        .access
      case _ where id.hasPrefix("full_access.show.kind."): .access
      case "grant.limit", "tight.untrusted", "tight.disclosure", "full_access.show.text",
        "mode.computer":
        .shares
      case _ where id.hasPrefix("denial."): .refusal
      default: .fixed(RuleWords.why(id))
      }
  }
}

/// The rules in the owner's words. What a rule does stands in the sentences of the daemon; here is what can be chosen.
enum RuleWords {
  static let modes = ["read_only", "ask", "run_everything"]

  /// After the name of the bot.
  static func mode(_ mode: String) -> String {
    switch mode {
    case "read_only": "only looks things up"
    case "ask": "asks before it does something"
    case "run_everything": "does things without asking"
    // A newer daemon has a mode that nobody here knows. It is not taken for one of these.
    default: "works in a way that this app does not know"
    }
  }

  /// What stands on a setting of one act, after the act. `allow` answers a wider setting only, so without one it says no
  /// more than that there is none.
  static func setting(_ value: JSONValue?) -> String {
    switch value {
    case .string("always_ask"): "needs my OK each time"
    case .string("block"): "never happens"
    case .string("allow"): "goes as usual, whatever I set more widely"
    case nil, .null: "goes as the bot usually does"
    default: "is set in a way that this app does not know"
    }
  }
  static let settings: [JSONValue] = [.null, .string("always_ask"), .string("block")]

  /// After "Words from Work": whether they may leave this Mac in a search or in the address of a page.
  static func search(_ stays: Bool) -> String {
    stays ? "go into no web search" : "may go into a web search"
  }

  /// Why a rule or a permission is shown and gives nobody anything.
  static func why(notCounting reason: String?) -> String {
    switch reason {
    case "not_confirmed": "Xinu Host has not taken this yet, so it does not count."
    case "unsigned": "You did not sign this, so it does not count."
    case "not_the_newest": "This is older than what you signed last, so it does not count."
    default: "Its signature no longer holds, so it does not count. Choose it again to sign it."
    }
  }

  /// "Poppy may create events" is the daemon's; this is the act alone: "Create an event".
  static func act(_ tool: String, _ operation: String) -> String {
    ActionWords.title(
      ActionContent(
        tool: tool, operation: operation, bot: "", space: "", machine: "", binding: 0, target: [:],
        payloadSha256: ""))
  }

  static func act(_ name: String) -> String {
    let parts = name.split(separator: ".", maxSplits: 1).map(String.init)
    return act(parts.first ?? name, parts.count > 1 ? parts[1] : "")
  }

  /// The parts of the key of a setting: `poppy/work/calendar.create`. A star stands for any.
  static func parts(of key: String) -> (bot: Slug?, space: Slug?, act: String)? {
    let parts = key.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard parts.count == 3 else { return nil }
    return (parts[0] == "*" ? nil : parts[0], parts[1] == "*" ? nil : parts[1], parts[2])
  }

  /// Whom or what a refusal is about.
  static func subject(_ denial: Rules.Denial) -> String {
    if case .object(let fields) = denial.subject, fields["kind"] == .string("exact") {
      return "exactly what you refused"
    }
    return denial.about.map(GrantWords.subject) ?? "something this app does not know"
  }

  // MARK: One that asked

  /// What the rule says, when it asks.
  static func title(_ id: String, bot: String?) -> String {
    let bot = bot ?? "This bot"
    return switch RuleKind(id) {
    case .rights: id == "mode.ask" ? "\(bot) asks before it does something" : "What \(bot) may do"
    case .setting: id == "setting.block" ? "You said never" : "You set this to always ask"
    case .search: "What stays on this Mac"
    case .access: isAboutPeople(id) ? "Who hears from your bots" : "Full access asks here"
    case .shares:
      switch id {
      case "tight.untrusted": "It had read something from outside"
      case "tight.disclosure": "It could tell others something private"
      case "grant.limit": "You allowed this, up to a limit"
      default: "This needs a permission of its own"
      }
    case .refusal: "You said never to this"
    case .fixed: "This always asks you"
    }
  }

  static func isAboutPeople(_ id: String) -> Bool {
    id.hasPrefix("floor.") || id.hasPrefix("full_access.show.kind.")
  }

  /// Each condition that nobody can set aside, by the start of its id, and why.
  private static let reasons: [(ids: [String], why: String)] = [
    (["floor.money"], "Real money goes out only with your signature, each time."),
    (
      ["floor.permanent_delete", "floor.bulk", "full_access.asks.not_kept"],
      "This cannot be undone, or it is a lot at once. So you see it before it happens."
    ),
    (
      [
        "floor.automation", "floor.new_bot", "floor.enable_script", "floor.more_authority",
        "full_access.asks.starts",
      ], "This would go on working or could do more by itself later. So you sign for each."
    ),
    (
      ["floor.install", "floor.package"],
      "Something new from outside gets in with this, so you look at each first."
    ),
    (["floor.credential_release"], "A stored sign-in is used only when you say so, each time."),
    (
      ["floor.cross", "floor.sensitive", "other_space", "store."],
      "Something private would leave the place where it belongs. No rule can allow that beforehand."
    ),
    (
      ["floor.earlier_copy", "dup."],
      "The same may have been sent already. Only you can know whether it should go once more."
    ),
    (
      ["floor.same_text", "floor.lint", "full_access.show.draft"],
      "Something about this message is unusual, so you read it before it goes."
    ),
    (
      ["floor.desktop_commit", "floor.errand", "tight."],
      "Your Mac could not be sure what this would do or whom it would tell. So it asks."
    ),
    (
      ["cli_cap", "device_cap", "device_gone"],
      "Somebody other than you could have written in this chat, so your rules do not count in it. Begin a new talk, and they count again."
    ),
    (["hard."], "Xinu Bot never does this, whoever asks."),
  ]

  static func why(_ id: String) -> String {
    reasons.first { $0.ids.contains { id.hasPrefix($0) } }?.why
      ?? "This kind of thing always needs your signature."
  }

  /// What asks the owner whatever they chose. It stands on the page of the rules and cannot be changed there.
  static let always = [
    "Spending real money", "Deleting for good, or moving many things at once",
    "Making a bot, an automation or a script, or letting one do more",
    "Installing or connecting something new", "Using a stored sign-in",
    "Taking something from one space to another",
    "Sending something again that may have gone already",
    "The first message to somebody new, unless you let messages go under Full access",
  ]

  // MARK: The rules that a card names

  /// The daemon ends each sentence with the id of its rule: "Nothing was ever sent to this address before.
  /// (floor.first_contact)". What stands between quotation marks is somebody else's and names nothing.
  static func ids(in rule: String) -> [String] {
    outside(rule).flatMap { $0.matches(of: named).map { String($0.1) } }
  }

  /// The same sentences without the ids, for the owner to read.
  static func plain(_ rule: String) -> String {
    rule.split(separator: "\"", omittingEmptySubsequences: false).enumerated().map { place, part in
      String(place.isMultiple(of: 2) ? part.replacing(named, with: ".") : part)
    }
    .joined(separator: "\"")
  }

  private static var named: Regex<(Substring, Substring)> {
    /\. \(([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\)(?=\s|$)/
  }
  private static func outside(_ rule: String) -> [Substring] {
    rule.split(separator: "\"", omittingEmptySubsequences: false).enumerated()
      .filter { $0.offset.isMultiple(of: 2) }.map(\.element)
  }

  /// What the button "Change this rule" of an approval opens. Nil: it names no rule.
  static func ask(_ rule: String, _ content: ActionContent) -> RuleAsk? {
    let ids = ids(in: rule)
    guard !ids.isEmpty else { return nil }
    return .rule(
      RuleAsk.Rule(
        ids: ids, bot: content.bot, space: content.space,
        act: "\(content.tool).\(content.operation)"))
  }
}
