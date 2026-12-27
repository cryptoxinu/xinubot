import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What the owner signs of a connector, inside the signing sheet: what the server is, and each tool. First stands what it
/// means, in plain words. Every value that will count is here, with all that the daemon says of it. Only what a program
/// alone can read is behind "Technical details". Of what counted before only the old words of a tool are shown.
struct ConnectorPage: View {
  let text: ChangeText

  var body: some View {
    let names = ConnectorWords.names(of: text)
    SheetQuestion(question: ConnectorWords.question(text))
    if let line = ConnectorWords.meaning(text) {
      Text(line).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true).padding(.top, Space.xs)
    }
    ForEach(Array(text.notes.enumerated()), id: \.offset) { _, note in SheetWarning("\(note)") }
    ForEach(ConnectorWords.inOrder(text)) { part in
      if let tool = ConnectorKey(part.item)?.tool, let rule = ToolRule(part.item.value) {
        SignedTool(
          name: tool, title: names[tool] ?? tool, rule: rule, before: ToolRule(part.before),
          lines: part.lines)
      } else {
        ServerFacts(part: part)
      }
    }
  }
}

/// The server itself, or a bot that gets it. When only the tools changed, its own facts stand below them all the same.
private struct ServerFacts: View {
  let part: ChangeText.Part

  var body: some View {
    let all = ConnectorWords.facts(part)
    let technical = all.filter { ConnectorWords.isTechnical($0, in: part.item.value) }
    Facts {
      ForEach(Array(all.enumerated()), id: \.offset) { _, fact in
        if !technical.contains(where: { $0.id == fact.id }) {
          SignedFact(ConnectorWords.plain(fact))
        }
      }
    }
    .padding(.top, Space.l)
    if !technical.isEmpty {
      TechnicalDetails(id: "signing.technical.\(part.item.key)") {
        Facts { ForEach(technical) { SignedFact($0) } }
      }
    }
  }
}

private struct SignedTool: View {
  let name: String
  /// Its name as people write it.
  let title: String
  let rule: ToolRule
  let before: ToolRule?
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Hairline().padding(.bottom, Space.s)
      Text(MarkedText.attributed(title)).exactly().font(Letters.message.medium)
        .accessibilityAddTraits(.isHeader)
      ToolWords(rule: rule, old: before?.description, lines: lines)
      Facts {
        SignedFact("Bots", ConnectorWords.setting(rule))
        SignedFact("Its answers", ConnectorWords.answers(rule))
        if let given = ToolLines(lines).given { SignedFact("Gets from a bot", given) }
        ForEach(ConnectorWords.unknown(rule)) { SignedFact($0) }
      }
      TechnicalDetails(id: "signing.technical.\(name)") {
        Facts {
          SignedFact("Its exact name", name)
          if let takes = ToolLines(lines).technical { SignedFact(ConnectorWords.fact(takes)) }
          SignedFact("Found as", rule.line)
          SignedFact("Its digest", rule.digest)
        }
      }
    }
    .padding(.top, Space.l)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("signing.tool.\(name)")
  }
}

/// What the daemon says of a tool, parted into what the owner reads at once and the one line that only says how the
/// tool is called. That line goes behind "Technical details" when all of it can be said in plain words, and stays where
/// it is when it changed or holds anything else than names and kinds.
struct ToolLines: Equatable {
  private(set) var shown: [String] = []
  private(set) var technical: String?
  /// "title, and if needed project, due".
  private(set) var given: String?

  init(_ lines: [String]) {
    let hasChanged = lines.contains {
      $0.hasPrefix("Before: \(Self.takes)") || $0 == "Before: nothing of \"Takes\""
    }
    for line in lines {
      if technical == nil, !hasChanged, let words = Self.words(line) {
        (technical, given) = (line, words)
      } else {
        shown.append(line)
      }
    }
  }

  private static let takes = "Takes: "
  private static let kinds: Set = [
    "string", "number", "integer", "boolean", "object", "array", "null", "anything",
  ]

  private static func words(_ line: String) -> String? {
    guard line.hasPrefix(takes) else { return nil }
    let all = line.dropFirst(takes.count)
    if all == "nothing" { return "Nothing" }
    var (needed, others): ([String], [String]) = ([], [])
    for one in all.components(separatedBy: ", ") {
      guard let match = one.wholeMatch(of: /([\w\-]+)(\??) \(([a-z ]+)\)/),
        match.3.split(separator: " or ").allSatisfy({ kinds.contains(String($0)) })
      else { return nil }
      if match.2.isEmpty { needed.append(String(match.1)) } else { others.append(String(match.1)) }
    }
    let rest = others.joined(separator: ", ")
    if needed.isEmpty { return "If needed \(rest)" }
    return needed.joined(separator: ", ") + (others.isEmpty ? "" : ", and if needed \(rest)")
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
      ForEach(Array(ToolLines(lines).shown.enumerated()), id: \.offset) { _, line in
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
  /// Above new tools. The Mac knows no more of one than its name when it sets it to "Off".
  static let guessed =
    "Which new tools begin as “Off” is a guess by their names, and it can miss one that sends or posts something. Look at what each does."

  /// What this signature does, as far as the signed text says it for certain.
  enum Kind: Equatable {
    case connect, remove, switchOff
    /// Tools that are new or not what they were.
    case allow
    /// Tools that stay what they are, with another rule, or some of them off.
    case change
    /// Only the server as it was, whose published things may be read.
    case read
  }

  /// The name is the id of the connector, for that is what gets signed.
  static func question(_ text: ChangeText) -> String {
    let name = "“\(server(of: text))”"
    let tools = toolParts(text)
    let them =
      tools.count == 1
      ? "the \(isChanged(tools[0]) ? "changed " : "")tool “\(names(of: text).values.first ?? "")”"
      : "these \(tools.count) tools"
    let ofIt = tools.count == 1 ? "" : " of \(name)"
    switch kind(text) {
    case .connect: return tools.isEmpty ? "Connect \(name)?" : "Connect \(name) with \(them)?"
    case .remove: return tools.isEmpty ? "Remove \(name)?" : "Remove \(them)\(ofIt)?"
    case .switchOff: return "Switch off \(tools.isEmpty ? name : them + ofIt)?"
    case .allow: return "Allow \(them)\(ofIt)?"
    case .change: return "Change what your bots may do with \(them)\(ofIt)?"
    case .read: return "Let bots read what \(name) publishes?"
    }
  }

  /// What stands on the button that signs it.
  static func act(_ text: ChangeText) -> String {
    switch kind(text) {
    case .connect: "Connect"
    case .remove: "Remove"
    case .switchOff: "Switch off"
    case .allow, .read: "Allow"
    case .change: "Confirm change"
    }
  }

  static func kind(_ text: ChangeText) -> Kind {
    let tools = toolParts(text)
    if let part = serverPart(text), part.before != part.item.value {
      guard case .object(let fields) = part.item.value else { return .remove }
      return fields["enabled"] == .bool(false) ? .switchOff : .connect
    }
    if tools.isEmpty { return .read }
    if tools.allSatisfy({ $0.item.value == .null }) { return .remove }
    let rules = tools.map { ToolRule($0.item.value) }
    if rules.allSatisfy({ $0?.setting == .off }) { return .switchOff }
    let isAllowed = zip(tools, rules).allSatisfy { part, rule in
      rule != nil && rule?.setting != .off && rule?.digest != ToolRule(part.before)?.digest
    }
    return isAllowed ? .allow : .change
  }

  /// One sentence below the question, only where the signed text bears it out.
  static func meaning(_ text: ChangeText) -> LocalizedStringResource? {
    switch kind(text) {
    case .connect where toolParts(text).isEmpty:
      serverPart(text)?.before == nil
        ? "What it can do is read once it is connected. Your bots can use none of its tools until you have allowed them on a sheet of their own."
        : "It is not what you allowed before. This is how it is now."
    case .allow where toolParts(text).allSatisfy(isChanged):
      toolParts(text).count == 1
        ? "It changed since you allowed it, so your bots cannot use it until you allow it again."
        : "They changed since you allowed them, so your bots cannot use them until you allow them again."
    default: nil
    }
  }

  /// New is the server first. When only its tools are asked about, they come first.
  static func inOrder(_ text: ChangeText) -> [ChangeText.Part] {
    if let part = serverPart(text), part.before != part.item.value { return text.parts }
    let isTool = { (part: ChangeText.Part) in ConnectorKey(part.item)?.tool != nil }
    return text.parts.filter(isTool) + text.parts.filter { !isTool($0) }
  }

  /// "delete_task" is "Delete task". A name with anything else in it, and two that would look the same, stay as they are.
  static func names(_ tools: [String]) -> [String: String] {
    let plain = tools.map { name in
      name.wholeMatch(of: /[A-Za-z0-9]+([_\-][A-Za-z0-9]+)*/) == nil
        ? name : name.replacing("_", with: " ").replacing("-", with: " ").firstUpper
    }
    return Dictionary(
      zip(tools, plain).map { name, words in
        (name, plain.count { $0 == words } == 1 ? words : name)
      }, uniquingKeysWith: { first, _ in first })
  }
  static func names(of text: ChangeText) -> [String: String] {
    names(toolParts(text).compactMap { ConnectorKey($0.item)?.tool })
  }

  private static func toolParts(_ text: ChangeText) -> [ChangeText.Part] {
    text.parts.filter { ConnectorKey($0.item)?.tool != nil }
  }
  private static func serverPart(_ text: ChangeText) -> ChangeText.Part? {
    text.parts.first { part in ConnectorKey(part.item).map { $0.tool == nil } ?? false }
  }
  private static func server(of text: ChangeText) -> String {
    text.parts.lazy.compactMap { ConnectorKey($0.item) }.first?.server ?? ""
  }
  /// The owner allowed something under this name before, and it is not this.
  private static func isChanged(_ part: ChangeText.Part) -> Bool {
    guard let old = ToolRule(part.before), let new = ToolRule(part.item.value) else { return false }
    return old.digest != new.digest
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

  /// All that is known of a server, or of whatever else came with the change.
  static func facts(_ part: ChangeText.Part) -> [ActionWords.Field] {
    let said = part.lines.map(fact)
    return ConnectorKey(part.item) == nil
      ? [other(part.item)] + said : said + server(part.item.value)
  }

  /// Numbers that only a program compares, and what goes without saying. Nothing here lets a bot do more.
  static func isTechnical(_ field: ActionWords.Field, in value: JSONValue) -> Bool {
    guard case .object(let fields) = value, fields[field.id] != nil else { return false }
    return ["digest", "localSummary"].contains(field.id)
      || (field.id == "enabled" && fields["enabled"] == .bool(true))
  }

  /// The daemon's short labels in the words of the app.
  static func plain(_ field: ActionWords.Field) -> ActionWords.Field {
    let names = ["For": "Who may use it"]
    let value = field.name == "Sign-in" && field.value == "none" ? "None" : field.value
    return ActionWords.Field(id: field.id, name: names[field.name] ?? field.name, value: value)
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
