import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What the owner signs of a connector, inside the signing sheet: what the server is, and each tool. Every value that
/// will count stands here whole, with all that the daemon says of it. Of what counted before only the old words of a
/// tool are shown.
struct ConnectorPage: View {
  let text: ChangeText

  var body: some View {
    SheetQuestion(question: ConnectorWords.question(text))
    ForEach(Array(text.notes.enumerated()), id: \.offset) { _, note in SheetWarning("\(note)") }
    ForEach(text.parts) { part in
      if let key = ConnectorKey(part.item), let tool = key.tool,
        let rule = ToolRule(part.item.value)
      {
        SignedTool(name: tool, rule: rule, before: ToolRule(part.before), lines: part.lines)
      } else {
        ServerFacts(part: part)
      }
    }
  }
}

/// The server itself, or a bot that gets it. When only the tools changed, its own facts stand above them all the same.
private struct ServerFacts: View {
  let part: ChangeText.Part

  var body: some View {
    Facts {
      ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in SignedFact(fact) }
    }
    .padding(.top, Space.l)
  }

  private var facts: [ActionWords.Field] {
    let said = part.lines.map(ConnectorWords.fact)
    guard ConnectorKey(part.item) != nil else {
      return [ConnectorWords.other(part.item)] + said
    }
    return said + ConnectorWords.server(part.item.value)
  }
}

private struct SignedTool: View {
  let name: String
  let rule: ToolRule
  let before: ToolRule?
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Hairline().padding(.bottom, Space.s)
      Text(MarkedText.attributed(name)).exactly().font(Letters.message.medium)
        .accessibilityAddTraits(.isHeader)
      ToolWords(rule: rule, old: before?.description, lines: lines)
      Facts {
        SignedFact("Bots", ConnectorWords.setting(rule))
        SignedFact("Found as", rule.line)
        SignedFact("Its answers", ConnectorWords.answers(rule))
        SignedFact("Its digest", rule.digest)
        ForEach(ConnectorWords.unknown(rule)) { SignedFact($0) }
      }
    }
    .padding(.top, Space.l)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("signing.tool.\(name)")
  }
}

/// What the vendor says of a tool, and what the daemon read out of its form.
struct ToolWords: View {
  let rule: ToolRule
  let old: String?
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if let old, old != rule.description {
        block("Before", old, Tint.text2)
        block("Now", rule.description, Tint.ink)
      } else {
        block("Its maker says", rule.description, Tint.ink)
      }
      ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
        Text(MarkedText.attributed(line)).exactly().font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
  }

  private func block(_ label: LocalizedStringKey, _ words: String, _ colour: Color) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(label).font(Letters.small).foregroundStyle(Tint.text2)
      Text(words.isEmpty ? "Nothing" : MarkedText.attributed(words)).exactly()
        .font(Letters.second).foregroundStyle(colour)
    }
    .accessibilityElement(children: .combine)
  }
}

enum ConnectorWords {
  /// The name is the id of the connector, for that is what gets signed.
  static func question(_ text: ChangeText) -> String {
    let keys = text.parts.compactMap { ConnectorKey($0.item) }
    let name = "“\(keys.first?.server ?? "")”"
    let tools = keys.filter { $0.tool != nil }.count
    let isNew = text.parts.contains { part in
      guard let key = ConnectorKey(part.item), key.tool == nil else { return false }
      return part.before != part.item.value
    }
    if tools == 0 { return isNew ? "Connect \(name)?" : "Let bots read what \(name) publishes?" }
    let many = tools == 1 ? "this tool" : "these \(tools) tools"
    return isNew ? "Connect \(name) with \(many)?" : "Sign \(many) of \(name)?"
  }

  static func setting(_ rule: ToolRule) -> String {
    switch rule.setting {
    case .off: "May not use it"
    case .asks: "Ask you each time"
    // To set a tool free counts only for one that reads. "Always" on a question is what lets another one act.
    case .free, nil:
      rule.onlyReads
        ? "Use it, because it only reads"
        : "Ask you as your rules say, because it can change something"
    }
  }

  static func answers(_ rule: ToolRule) -> String {
    rule.readsPrivate ? "Count as private" : "Hold nothing private"
  }

  /// "Address: https://…" becomes a name and a fact.
  static func fact(_ line: String) -> ActionWords.Field {
    guard let colon = line.firstRange(of: ": ") else {
      return ActionWords.Field(id: line, name: "Also", value: line)
    }
    let name = String(line[..<colon.lowerBound])
    return ActionWords.Field(id: line, name: name, value: String(line[colon.upperBound...]))
  }

  /// The fields of the signed value that no line has said in words.
  static func server(_ value: JSONValue) -> [ActionWords.Field] {
    guard case .object(let fields) = value else {
      return [ActionWords.Field(id: "taken", name: "Connector", value: "Taken away")]
    }
    let names = [
      "localSummary": "Known as", "enabled": "Switched on", "digest": "Its digest",
      "issuer": "Signs in at", "resource": "Signs in for",
    ]
    return fields.keys.sorted().compactMap { key in
      fields[key].flatMap(ActionWords.value).map {
        ActionWords.Field(id: key, name: names[key] ?? key, value: $0)
      }
    }
  }

  /// The tools that a bot has afterwards, or anything else that came with the change.
  static func other(_ item: PolicyNow.Item) -> ActionWords.Field {
    let value = ActionWords.value(item.value) ?? "Taken away"
    let suffix = ".tools.allow"
    guard item.kind == "bot_permission", item.key.hasSuffix(suffix) else {
      return ActionWords.Field(id: item.key, name: item.key, value: value)
    }
    return ActionWords.Field(
      id: item.key, name: "Tools of \(item.key.dropLast(suffix.count))", value: value)
  }

  private static let said: Set = [
    "toolDigest", "localSummary", "description", "effect", "setting", "readsPrivate",
  ]
  /// A field that a newer daemon wrote is shown as it is.
  static func unknown(_ rule: ToolRule) -> [ActionWords.Field] {
    rule.fields.keys.filter { !said.contains($0) }.sorted().map {
      ActionWords.Field(
        id: $0, name: $0, value: rule.fields[$0].flatMap(ActionWords.value) ?? "Nothing")
    }
  }
}
