import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// The owner's rules on their pages. Every change is put down on the Mac first: what comes back is what gets signed, and
/// this app never makes up the text of one.
@MainActor @Observable
final class RulesModel {
  private(set) var rights: BotDetail.Rights?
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
    if let bot, let detail = try? await workspace.bot(bot) { rights = detail.rights }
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
