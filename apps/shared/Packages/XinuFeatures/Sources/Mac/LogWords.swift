import Foundation
import XinuCards
import XinuProtocol
import XinuSync

/// One entry of the log of what was done, in the owner's words. The log holds names and digests and no content, so what
/// an act was about comes from its card, where this device has it.
struct LogLine: Equatable {
  let title: String
  /// Whom or what it was about.
  var about: String?
  var bot: Slug?
  /// What the owner's rules said of it.
  var rule: String?
  var result: String?
  let symbol: String

  /// What can be looked for, and the kind that the Mac gives it.
  static let kinds: [(kind: String, words: String)] = [
    ("decision", "what your rules decided"), ("approval", "what you answered"),
    ("dispatch", "what your bots did"), ("receipt", "what became of it"),
    ("grant", "what you allowed for good"), ("revoke", "what you took back"),
    ("policy", "changes of your rules"), ("limit", "changes of what it may cost"),
    ("search", "searches in the web"), ("sign_in", "sign-ins"), ("vault", "your vault"),
    ("backup", "backups"), ("update", "new versions"), ("pairing", "new devices"),
    ("purge", "what was removed"),
  ]

  init(_ entry: AuditEntry, bots: [RunId: Slug] = [:], cards: [ActionId: CardRecord] = [:]) {
    symbol = Self.symbol(entry.kind)
    guard !entry.isRemoved else {
      title = "Content removed"
      result = "You had it deleted. That something stood here stays."
      return
    }
    let act = Self.act(entry, cards)
    bot = entry.said("bot") ?? entry.said("runId").flatMap { bots[$0] } ?? act?.bot
    let named = act?.words ?? "Something it wanted to do"
    switch entry.kind {
    case "decision":
      title = named
      about = act?.about ?? entry.said("account")
      result = Self.decided(entry.said("answer"))
      rule = Self.rule(entry)
    case "approval":
      title = named
      about = act?.about
      result = Self.answered(entry.said("decision"))
    case "dispatch":
      title = named
      about = act?.about
      result = "It was started"
    case "receipt", "resolve":
      title = named
      about = act?.about
      result = Self.became(entry.said("state") ?? entry.said("outcome"))
    case "undo": (title, about, result) = (named, act?.about, "It was called back")
    case "send.reported": (title, about, result) = (named, act?.about, "It says that it was sent")
    case "grant":
      title = named
      result = entry.said("scope") == "task" ? "Allowed for one task" : "Allowed for good"
    case "revoke":
      title = "A permission ended"
      result = entry.said("reason").map(Self.plain)
    case "policy": (title, result) = Self.policy(entry)
    case "limit":
      title =
        entry.said("limit").map { key in
          SpendingLimit(key: key.hasPrefix("run:") ? "run" : key).title(Words.space)
        } ?? "What it may cost"
      result = entry.number("ceilingMicro").map { "At most \(Money.words($0))" }
    case "search":
      title = entry.said("query").map { "Looked for “\($0)”" } ?? "Looked for something"
      about = entry.said("provider").map(SpendingWords.provider)
      if entry.said("reason") != nil { result = "The account did not answer it" }
    case "price.set":
      title = "You entered a price"
      about =
        entry.said("model").map(ModelName.words)
        ?? entry.said("provider").map(SpendingWords.provider)
    case "sign_in":
      title = "A sign-in"
      about = entry.said("service").map(Self.plain) ?? entry.said("account")
    case "extension":
      title = "A connector"
      about = entry.said("server")
      result = entry.said("what").map(Self.plain)
    case "vault", "backup", "secret", "update", "access":
      title = Self.others[entry.kind] ?? Self.plain(entry.kind)
      result = (entry.said("what") ?? entry.said("did") ?? entry.said("result")).map(Self.plain)
    default:
      // A newer Mac writes kinds that nobody here knows. They are shown by their name.
      title = Self.others[entry.kind] ?? Self.plain(entry.kind)
    }
  }

  private static let others = [
    "vault": "Your vault", "backup": "Backup", "secret": "A stored key", "update": "A new version",
    "access": "Who may see what", "pairing": "A device wanted to come in",
    "pause": "Paused", "resume": "Working again", "purge": "Something was removed for good",
    "restore": "Your Mac was put back from a backup", "restore.seen": "You read what came back",
    "redaction": "Private words were taken out", "ledger": "Entries of another device came in",
    "start": "Your Mac started",
  ]

  private static func symbol(_ kind: String) -> String {
    switch kind {
    case "decision", "policy", "limit", "grant", "revoke": "checkmark.shield"
    case "approval", "resolve": "hand.tap"
    case "dispatch", "receipt", "send.reported": "arrow.up.right"
    case "undo": "arrow.uturn.backward"
    case "search": "magnifyingglass"
    case "vault", "secret", "sign_in", "access", "redaction": "lock"
    case "backup", "restore", "restore.seen", "ledger": "externaldrive"
    case "purge": "trash"
    case "pause", "resume": "pause"
    default: "list.bullet"
    }
  }

  /// What was to be done, by the entry itself or by the card that asked for it.
  private static func act(_ entry: AuditEntry, _ cards: [ActionId: CardRecord])
    -> (words: String, about: String?, bot: Slug?)?
  {
    let card = entry.said("actionId").flatMap { cards[$0] }
    var about: String?
    var content: ActionContent?
    if case .approval(let approval)? = card?.body {
      about = ActionWords.place(approval.target)?.words
      content = try? JSONDecoder().decode(ActionContent.self, from: Data(approval.digestInput.utf8))
    }
    if let tool = entry.said("tool"), let operation = entry.said("operation") {
      return (RuleWords.act(tool, operation), about, content?.bot)
    }
    guard let content else { return nil }
    return (RuleWords.act(content.tool, content.operation), about, content.bot)
  }

  private static func decided(_ answer: String?) -> String? {
    switch answer {
    case "allow": "Your rules let it go"
    case "ask": "Your rules asked you"
    case "block": "Your rules stopped it"
    case let state?: became(state)
    case nil: nil
    }
  }

  private static func answered(_ decision: String?) -> String? {
    switch decision {
    case "once": "You allowed it once"
    case "task": "You allowed it for the task"
    case "always": "You allowed it for good"
    case "never": "You said never"
    case "deny": "You said no"
    default: nil
    }
  }

  private static func became(_ state: String?) -> String? {
    switch state {
    case "confirmed": "It happened"
    case "unconfirmed": "Nobody can say whether it happened"
    case "not_applied", "failed": "It did not happen"
    case "refused": "It was refused"
    case "expired": "The time to answer ran out"
    case "superseded": "Something newer took its place"
    case "approved": "It may go"
    default: state.map(plain)
    }
  }

  /// The rules that spoke, without those that nobody here has words for.
  private static func rule(_ entry: AuditEntry) -> String? {
    var titles: [String] = []
    for case .string(let id) in entry.list("rules") {
      let title = RuleWords.title(id, bot: "The bot")
      if !titles.contains(title) { titles.append(title) }
    }
    return titles.isEmpty ? nil : titles.prefix(2).joined(separator: ", ")
  }

  private static func policy(_ entry: AuditEntry) -> (String, String?) {
    if entry.has("declined") { return ("A change of your rules", "You did not want it") }
    if entry.said("folderId") != nil {
      return ("A folder of your Mac", entry.said("access") == nil ? "Taken back" : "Shared")
    }
    if entry.said("refused") != nil {
      return ("One of your rules", "It did not count, because its signature no longer held")
    }
    let count = max(entry.list("items").count, entry.list("unsigned").count)
    guard count > 0 else { return ("Your rules", nil) }
    return ("Your rules", count == 1 ? "1 rule changed" : "\(count) rules changed")
  }

  /// `put_back`: "Put back".
  private static func plain(_ word: String) -> String {
    word.replacing("_", with: " ").replacing("-", with: " ").firstUpper
  }

  /// Everything below the title, for the eye and for whoever listens.
  func line(_ name: (Slug) -> String, at time: String) -> String {
    [time, bot.map(name), about, result, rule].compactMap(\.self).joined(separator: " · ")
  }
}
