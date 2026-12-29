import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// The owner's rules on their pages. Every change is put down on the Mac first: what comes back is what gets signed, and
/// this app never makes up the text of one.
@MainActor @Observable
final class RulesModel {
  private(set) var rights: BotDetail.Rights?
  private(set) var mailboxes: [Mailbox] = []
  private(set) var isBusy = false
  let bot: Slug?
  let access: AccessModel
  private let workspace: Workspace
  private let stage: Stage

  init(_ bot: Slug?, workspace: Workspace, access: AccessModel, stage: Stage) {
    (self.bot, self.workspace, self.access, self.stage) = (bot, workspace, access, stage)
  }

  var rules: Rules? { access.rules }

  func read() async {
    await access.load()
    guard let bot else { return }
    if let detail = try? await workspace.bot(bot) { rights = detail.rights }
    if let answer = try? await workspace.connections() {
      mailboxes = answer.accounts.flatMap(Mailbox.all(of:))
    }
  }

  // MARK: A mailbox of its own

  struct Mailbox: Identifiable, Equatable {
    let id: AccountId
    let name: String
    let space: Slug
    /// Not there while its service has not said whose it is.
    let address: String?
    var key: String { "mail:\(id):of_bot" }

    /// The mail of one connection, which is a part of it or the whole.
    static func all(of row: ConnectionView) -> [Mailbox] {
      let mail = (row.parts ?? []).filter { $0.service.hasSuffix("_mail") }.map(\.id)
      let ids = row.service.hasSuffix("_mail") ? [row.id] : mail
      let address = [row.address, row.label].compactMap(\.self).first { $0.contains("@") }
      return ids.map {
        Mailbox(id: $0, name: row.address ?? row.label, space: row.space, address: address)
      }
    }
  }
  /// Whose mailbox it is, and the addresses of which the owner says that nobody but them writes from there.
  struct Owner: Equatable {
    let bot: Slug
    var from: [String]

    init(bot: Slug, from: [String]) { (self.bot, self.from) = (bot, from) }
    init?(_ value: JSONValue?) {
      guard case .object(let parts)? = value, case .string(let bot)? = parts["bot"],
        case .array(let from)? = parts["from"]
      else { return nil }
      self.init(
        bot: bot,
        from: from.compactMap { if case .string(let address) = $0 { address } else { nil } })
    }
    var value: JSONValue {
      .object(["bot": .string(bot), "from": .array(from.map(JSONValue.string))])
    }
    /// With this address, or without it if it is one of them.
    func turning(_ address: String) -> Owner {
      Owner(
        bot: bot,
        from: from.contains(address) ? from.filter { $0 != address } : from + [address])
    }
  }

  func owner(of box: Mailbox) -> Owner? {
    guard let item = item("thing_setting", box.key), item.counts else { return nil }
    return Owner(item.value)
  }
  var ownMailboxes: [Mailbox] {
    guard let bot else { return [] }
    return mailboxes.filter { owner(of: $0)?.bot == bot }
  }
  /// The addresses from which the owner may say that only they write: those of the mailboxes that are no bot's.
  func addresses(for box: Mailbox) -> [String] {
    let theirs = mailboxes.filter { $0.id != box.id && owner(of: $0) == nil }.compactMap(\.address)
    let named = owner(of: box)?.from ?? []
    return Set(theirs + named).subtracting([box.address].compactMap(\.self)).sorted()
  }
  /// Those that are no bot's yet, where this one works.
  func freeMailboxes(in spaces: [Slug]) -> [Mailbox] {
    mailboxes.filter { spaces.contains($0.space) && owner(of: $0) == nil }
  }

  // MARK: What is set

  /// What the owner set for single acts. Full access and the connections have pages of their own.
  var settings: [Rules.Item] {
    (rules?.items ?? []).filter { item in
      guard item.kind == "thing_setting", let parts = RuleWords.parts(of: item.key) else {
        return false
      }
      return bot == nil || parts.bot == nil || parts.bot == bot
    }
  }

  /// Those that speak of exactly this act, the closest first.
  func settings(for rule: RuleAsk.Rule) -> [Rules.Item] {
    if let tool = rule.tool { return settings(ofTool: tool, for: rule) }
    guard let act = rule.act else { return settings.filter { $0.value != .string("allow") } }
    let any = act.split(separator: ".").first.map { "\($0).*" }
    return (rules?.items ?? []).filter { item in
      guard item.kind == "thing_setting", let parts = RuleWords.parts(of: item.key) else {
        return false
      }
      return (parts.act == act || parts.act == any)
        && (parts.bot == nil || rule.bot == nil || parts.bot == rule.bot)
        && (parts.space == nil || rule.space == nil || parts.space == rule.space)
    }
    .sorted { $0.key.count { $0 == "*" } < $1.key.count { $0 == "*" } }
  }

  /// Of a tool of an outside service: the one that is signed with the tool itself, for every bot, and before it those
  /// for one bot or space.
  private func settings(ofTool tool: ConnectorKey, for rule: RuleAsk.Rule) -> [Rules.Item] {
    let own = (rules?.items ?? []).filter { item in
      guard item.kind == "thing_setting", let parts = RuleWords.parts(of: item.key) else {
        return false
      }
      return parts.act == rule.act
        && (parts.bot == nil || rule.bot == nil || parts.bot == rule.bot)
        && (parts.space == nil || rule.space == nil || parts.space == rule.space)
    }
    return own + [item("thing_setting", tool.key)].compactMap(\.self)
  }

  func item(_ kind: String, _ key: String) -> Rules.Item? {
    rules?.items.first { $0.kind == kind && $0.key == key }
  }

  func items(_ kind: String) -> [Rules.Item] { (rules?.items ?? []).filter { $0.kind == kind } }

  /// The seconds in which a message can be called back.
  var undoSeconds: Int {
    guard case .integer(let seconds)? = item("thing_setting", "undo_seconds")?.value else {
      return Self.usualUndo
    }
    return Int(seconds)
  }
  static let usualUndo = 10
  static let undoChoices = [0, 5, 10, 20, 30]

  /// How many messages a day go out by the rules alone, before the next one is shown first.
  var repliesPerDay: Int {
    guard case .integer(let count)? = item("thing_setting", Self.replies)?.value else {
      return Self.usualReplies
    }
    return Int(count)
  }
  static let replies = "send.replies_per_day"
  static let usualReplies = 20
  static let replyChoices = [0, 5, 10, 20, 50]

  /// A second model looks at what may go to others, and can only make a question of it.
  var looksTwice: Bool {
    guard let item = item("thing_setting", "second_look"), item.counts else { return false }
    return item.value == .bool(true)
  }

  func staysHere(_ space: Slug) -> Bool {
    item("thing_setting", "local_only.\(space)")?.value == .bool(true)
  }

  var denials: [Rules.Denial] {
    (rules?.denials ?? []).filter { bot == nil || $0.bot == nil || $0.bot == bot }
  }

  // MARK: Changing it

  /// Holds at once when it only takes away from what bots may do; else the sheet shows what the Mac wrote down.
  func change(_ kind: String, _ key: String, _ value: JSONValue) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      let answer = try await workspace.stage([
        .object(["kind": .string(kind), "key": .string(key), "value": value])
      ])
      await read()
      guard answer.inForce != true else { return }
      await stage.perform(.sign(.owner(OwnerAsk.policy(answer))), card: nil)
    } catch { stage.problem = Words.problem(error) }
  }

  func change(right name: String, _ value: JSONValue) async {
    guard let bot else { return }
    await change("bot_permission", "\(bot).\(name)", value)
  }

  func act(_ change: @escaping @MainActor () async throws -> SigningRequest?) {
    Task {
      do {
        if let request = try await change() { await stage.perform(.sign(request), card: nil) }
      } catch { stage.problem = Words.problem(error) }
    }
  }
}
