import Foundation
import XinuProtocol
import XinuSync

/// The tools of one connector as the owner sees and sets them, before anything is signed: those that wait to be looked
/// at, and those that are signed already.
struct ToolChoices: Equatable {
  struct Tool: Equatable, Identifiable {
    let name: String
    let key: String
    /// What the daemon says of it. Of a tool that is signed already nothing is said again.
    var lines: [String] = []
    /// The rule that counted before the tool changed.
    var before: ToolRule?
    var waits = false
    /// As the daemon has it, and as the owner wants it.
    let given: ToolRule
    var rule: ToolRule
    var id: String { key }
    var isEdited: Bool { rule != given }
    /// The vendor's words before, when they are others now.
    var oldDescription: String? {
      before.flatMap { $0.description == rule.description ? nil : $0.description }
    }
  }

  /// Neither the text nor its digest can be believed, so nothing of it is shown.
  struct Unreadable: Error {}

  let change: PolicyNow.Change?
  let policyVersion: Int
  var tools: [Tool]

  /// `thing` is the key of the connector, and `waiting` the change that its row names.
  init(_ policy: PolicyNow, of thing: String, waiting: ProposalId?) throws {
    let change = waiting.flatMap { id in policy.pending.first { $0.pendingId == id } }
    let text = change.flatMap { ChangeText($0, digest: $0.diffDigest) }
    if change != nil, text == nil { throw Unreadable() }
    let isOurs = { (item: PolicyNow.Item) -> String? in
      guard item.key.hasPrefix(thing + ":") else { return nil }
      return ConnectorKey(item)?.tool
    }
    let new = (text?.parts ?? []).compactMap { part -> Tool? in
      guard let name = isOurs(part.item), let rule = ToolRule(part.item.value) else { return nil }
      return Tool(
        name: name, key: part.item.key, lines: part.lines, before: ToolRule(part.before),
        waits: true, given: rule, rule: rule)
    }
    let known = Set(new.map(\.key))
    let signed = policy.items.compactMap { item -> Tool? in
      guard !known.contains(item.key), let name = isOurs(item), let rule = ToolRule(item.value)
      else { return nil }
      return Tool(name: name, key: item.key, given: rule, rule: rule)
    }
    (self.change, policyVersion) = (change, policy.policyVersion)
    tools = new + signed.sorted { $0.name < $1.name }
  }

  var waiting: [Tool] { tools.filter(\.waits) }
  /// The owner has never signed for one of them.
  var hasNew: Bool { tools.contains { $0.waits && $0.before == nil } }
  var isEdited: Bool { tools.contains(where: \.isEdited) }
  /// Without its line a bot would never find a tool.
  var canGoOn: Bool { (change != nil || isEdited) && tools.allSatisfy(\.rule.hasLine) }

  /// Every tool of the list, also one that is signed already: what is asked for is read once more before it is signed.
  mutating func setAll(_ setting: ToolRule.Setting?) {
    for index in tools.indices { tools[index].rule.setting = setting }
  }

  /// What is asked for in place of the change that waits: the same with what the owner chose.
  var items: [PolicyNow.Item] {
    let edited = Dictionary(
      tools.filter(\.isEdited).map { ($0.key, $0.rule.value) }, uniquingKeysWith: { $1 })
    let offered = (change?.items ?? []).map { item in
      PolicyNow.Item(kind: item.kind, key: item.key, value: edited[item.key] ?? item.value)
    }
    return offered
      + tools.filter { !$0.waits && $0.isEdited }.map {
        PolicyNow.Item(kind: "thing_setting", key: $0.key, value: $0.rule.value)
      }
  }
}
