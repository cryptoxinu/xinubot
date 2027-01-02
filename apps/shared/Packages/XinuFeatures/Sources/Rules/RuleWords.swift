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
  /// So many messages a day go out by the rules alone.
  case count
  /// Nobody can choose here, and why.
  case fixed(String)

  init(_ id: String) {
    self =
      switch id {
      case "mode.ask", "mode.read_only", "mode.run_everything", "bot_permission", "parent_tools":
        .rights
      case "floor.always_ask", "setting.block": .setting
      case "setting.local_only": .search
      // The page of full access has the choice whom bots write to, and the permissions beside it.
      case "ask_first", "unattended_cap", "full_access.asks.new", "floor.first_contact",
        "floor.several_people", "floor.group", "floor.invitation", "floor.text":
        .access
      case _ where id.hasPrefix("full_access.show.kind."): .access
      case "grant.limit", "tight.untrusted", "tight.disclosure", "full_access.show.text",
        "mode.computer":
        .shares
      case _ where id.hasPrefix("denial."): .refusal
      case RulesModel.replies: .count
      default: .fixed(RuleWords.why(id))
      }
  }
}

extension RuleAsk.Rule {
  /// The tool of an outside service that it is about.
  var tool: ConnectorKey? {
    guard let act, act.hasPrefix("mcp:"), act.hasSuffix(RuleWords.call),
      let key = ConnectorKey(String(act.dropLast(RuleWords.call.count))), key.tool != nil
    else { return nil }
    return key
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

  /// After "By your rules alone", and before "a day may go out unshown.".
  static func messages(_ count: Int) -> String {
    switch count {
    case ...0: "no message"
    case 1: "one message"
    default: "up to \(count) messages"
    }
  }

  /// After "What goes to others without your OK".
  static func look(_ isOn: Bool) -> String {
    isOn ? "is first looked at by a second model" : "goes at once"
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
    // The name of a tool of an outside service is its maker's and can have a point in it.
    if name.hasPrefix("mcp:"), name.hasSuffix(call) {
      return act(String(name.dropLast(call.count)), "call")
    }
    let parts = name.split(separator: ".", maxSplits: 1).map(String.init)
    return act(parts.first ?? name, parts.count > 1 ? parts[1] : "")
  }

  /// How the call of a tool of an outside service ends, as "mcp:notes:add.call".
  static let call = ".call"

  /// What the owner set, wherever it stands. The rule of a tool of an outside service holds more than the setting.
  static func chosen(in item: Rules.Item) -> JSONValue {
    guard let rule = toolRule(item) else { return item.value }
    return rule.setting.map { .string($0.rawValue) } ?? .null
  }

  /// The value that says this instead. The rest of what was signed of a tool stays as it is.
  static func value(of item: Rules.Item, choosing setting: JSONValue) -> JSONValue {
    guard var rule = toolRule(item) else { return setting }
    if case .string(let word) = setting {
      rule.setting = ToolRule.Setting(rawValue: word)
    } else {
      rule.setting = nil
    }
    return rule.value
  }

  private static func toolRule(_ item: Rules.Item) -> ToolRule? {
    ConnectorKey(item.key)?.tool == nil ? nil : ToolRule(item.value)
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
    case .access:
      switch id {
      case "ask_first": "“Ask first” was on"
      case "unattended_cap": "You did not start this, or were away"
      default: isAboutPeople(id) ? "Who hears from your bots" : "Full access asks here"
      }
    case .shares:
      switch id {
      case "tight.untrusted": "It had read something from outside"
      case "tight.disclosure": "It could tell others something private"
      case "grant.limit": "You allowed this, up to a limit"
      default: "This needs a permission of its own"
      }
    case .refusal: "You said never to this"
    case .count: "Enough went out by itself today"
    case .fixed:
      id.hasPrefix("look.")
        ? "The second look was not sure"
        : isOff(id) ? "This stays off" : "This always asks you"
    }
  }

  static func isAboutPeople(_ id: String) -> Bool {
    id.hasPrefix("floor.") || id.hasPrefix("full_access.show.kind.")
  }

  /// Nobody is asked about these. A purchase is blocked before `floor.money` is reached, but an old card can name it.
  private static func isOff(_ id: String) -> Bool {
    id == "floor.money" || id == "health.stays" || id.hasPrefix("hard.")
  }

  /// What full access has to do with a rule that asked. It is one yes of several: a permission that the owner signed is
  /// another, and the mode of a bot a third.
  static func access(_ id: String, isFull: Bool, reaches: Bool) -> String {
    if id == "floor.invitation" {
      return
        "Full access invites nobody. An event with other people waits for your OK, unless a permission that you signed covers exactly these people, or your own message told the bot to invite them."
    }
    if isAboutPeople(id) {
      return
        reaches
        ? "With full access you choose who hears from your bots without your OK. Otherwise such a message waits for you, unless a permission that you signed covers it."
        : "Full access sends no messages in this version. Such a message waits for your OK, unless a permission that you signed covers it."
    }
    let why: String? =
      switch id {
      case "ask_first":
        "“Ask first” was on for this bot, or for one that gave it the work. It holds whatever their mode."
      case "unattended_cap":
        "When you did not start the work, or are away, a bot’s mode is not enough for this."
      default: nil
      }
    let now =
      !isFull
      ? "With full access most work on your own things needs no question, also when you are away."
      : id == "full_access.asks.new"
        ? "Full access is on. This version can do more than you signed for, and that asks."
        : "Full access is on now. What it does not cover still asks."
    return [why, now].compactMap(\.self).joined(separator: " ")
  }

  /// Each condition that nobody can set aside, by the start of its id, and why.
  private static let reasons: [(ids: [String], why: String)] = [
    (["floor.money"], "No bot can spend real money, with or without your OK."),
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
    (
      ["full_access.asks.place"],
      "You have opened no folder there for writing, so your word opens this one place."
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
    (
      ["heard_open"],
      "This was said in a live talk over the loudspeaker, or after a name that your Mac heard, so anybody in the room could have said it. With headphones on, or with the button, your words count as yours."
    ),
    (
      ["health.stays"],
      "Your numbers from Apple Health stay in the chat and are written nowhere else. No rule can change that."
    ),
    (
      ["look."],
      "It could have gone without your OK. You have a second model look at what goes to others, and it wants you to see this one. You choose that under Rules."
    ),
    (["hard."], "Xinu Bot never does this, whoever asks."),
  ]

  static func why(_ id: String) -> String {
    reasons.first { $0.ids.contains { id.hasPrefix($0) } }?.why
      ?? "This kind of thing always needs your signature."
  }

  // MARK: What asks and what stays off, as the policy has it

  /// Only a yes to this very act answers these (`SIGNATURE_REASONS` in `daemon/src/policy/asks.ts`).
  static let eachTime = [
    "Deleting for good", "A file that starts by itself",
    "Making a bot, giving one more rights, or raising a limit",
    "Connecting an account, or adding a service or an extension", "Using a stored sign-in",
    "Taking something from one space to another",
    "Sending something again that may have gone already",
  ]
  static let eachTimeNote =
    "These need your OK every time. No mode, no permission and no full access changes that."

  /// A permission can answer these beforehand (`CONDITIONS` in the same file), and the mode of a bot cannot.
  static let unlessSigned = [
    "New work that starts by itself, except a reminder or a check that costs nothing",
    "A message to somebody new, to several people or to a group",
    "Inviting people to an event", "Filling in and sending a web form",
    "Putting many things in the Trash at once", "A program package that was not used before",
  ]
  static func unlessSignedNote(reaches: Bool) -> String {
    let covered = "These need your OK, unless a permission that you signed covers them."
    return reaches
      ? "\(covered) For messages, your choice under Full access counts too."
      : "\(covered) A bot’s mode is not enough, and neither is full access."
  }

  /// Hard blocks, and what the house refuses a bot.
  static let off = [
    "Spending real money",
    "Unlocking doors, opening garage doors, gates or valves, and switching off alarms",
    "Switching on ovens and heaters, or setting the heating outside its limits",
  ]
  static let offNote = "No bot can do these, with or without your OK."

  /// The labels of what a bot has read ask in every mode. What goes on all the same is named, for not everything asks.
  static let outside =
    "Once a bot has read a web page, a mail or a file from outside, it asks before it sends a message or does anything else outside Xinu Bot. Some things can still go on: small changes to your own things that Undo takes back, looking something up on a site that you named or connected, and what you signed a permission for that covers such text."

  /// What full access itself still asks about, on its page.
  static let withFullAccess = [
    "Deleting for good, and changes that Undo cannot take back",
    "Moving more than 20 files at once, or more than 100 a day",
    "A file that starts by itself", "Making a bot, or giving one more rights",
    "Connecting an account, adding a service, or using a stored sign-in",
    "Taking something from one space to another",
  ]
  /// The two other ways to a yes. Neither is part of what full access signs.
  static let besideFullAccess =
    "Full access does not cover setting things at home, or tools of other services that change something. There a bot asks, unless its own mode or another permission that you signed lets it go."
  /// The line of the daemon on its sheet, letter by letter (`noneSends` in `daemon/src/policy/access.ts`). Both sides hold
  /// it against `proto/fixtures/access-words.json`.
  static let noneSends =
    "In this version full access lets no bot send by itself. Two other things do. A permission that you signed lets each message go that it covers, without your Send. And a bot whose own mode is to work without asking needs no permission: it sends to people you have written to, and does other things outside, for example at home or through a tool of an outside service, which can send something too. It does so only in work that you began, while you are there, and once it has read something from outside it asks before what you did not order. Every other message that a bot writes waits for your Send, and so does each draft that Xinu Bot is unsure of. What you set to ask each time, or turned off, stays so."
  static let noMessages =
    "\(noneSends) These choices count for every bot once you sign for a version that can send."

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
