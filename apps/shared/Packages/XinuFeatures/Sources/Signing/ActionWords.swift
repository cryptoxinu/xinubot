import Foundation
import Look
import XinuCards
import XinuProtocol
import XinuVerify

/// What an action does, in words made here from its tool, operation and target. A bot's own description never gets on
/// the signing sheet.
enum ActionWords {
  static func title(_ content: ActionContent) -> String {
    switch (content.tool, content.operation) {
    case ("draft_message", "send"): return send(content.target)
    case ("x", "delete_own"): return "Take back a post on X"
    case ("files_write", "write"): return "Write a file"
    case ("files_write", "edit"): return "Change a file"
    case ("files_write", "move"): return "Move a file"
    case ("files_write", "trash"): return "Put a file in the Trash"
    case ("sheet", "create"): return "Make a table"
    case ("sheet", "edit"): return "Change a table"
    case ("sheet", "undo"): return "Take back a change"
    case ("doc", "create"): return "Make a document"
    case ("doc", "edit"): return "Change a document"
    case ("doc", "pdf"): return "Make a PDF"
    case ("shell", "run"): return "Run a command"
    case ("web_fetch", "fetch"): return "Open a web address"
    case ("web_search", _): return "Search the web"
    case ("browser", "act"): return "Act on a website"
    case ("browser", "download"): return "Download a file"
    case ("sign_in", _):
      return isVaultUse(content.target) ? "Sign in with your saved login" : "Sign in"
    case ("mail", "label"): return "Label mail"
    case ("mail", "archive"): return "Archive mail"
    case ("mail", "leave_list"): return "Leave a mailing list"
    case ("vault", "use"): return use(content.target)
    case ("vault", "read"): return "Let an AI model read something from your vault"
    case ("calendar", "create"): return "Create an event"
    case ("calendar", "update"): return "Change an event"
    case ("calendar", "delete"): return "Delete an event"
    case ("calendar", "respond"): return "Answer an invitation"
    case ("slack", "react"): return "React in Slack"
    case ("slack", "delete_own"): return "Delete a Slack message"
    case ("reminders", "create"): return "Create a reminder"
    case ("reminders", "update"): return "Change a reminder"
    case ("notes", "create"): return "Create a note"
    case ("notes", "append"): return "Add to a note"
    case ("schedule", "create"): return "Create an automation"
    case ("schedule", "update"): return "Change an automation"
    case ("schedule", "enable"): return "Switch on an automation"
    case ("bot_admin", "create"): return "Create a bot"
    case ("buy", "checkout"): return sum(content.target).map { "Pay \($0)" } ?? "Pay at a shop"
    case ("computer", "act"): return "Control your Mac"
    default: return other(content)
    }
  }

  /// By where it goes: the name of the item stands among the facts.
  private static func use(_ target: JSONObject) -> String {
    switch vaultUse(target)?.place {
    case .command: "Give something from your vault to a command"
    case .person: "Send something from your vault"
    case .document: "Write something from your vault into a file"
    default: "Use something from your vault"
    }
  }

  /// What a purchase costs, as the daemon read it from the last page of the shop (L83): "18.40 EUR". Anything that is
  /// not one plain number and a currency is no sum, and stands among the facts as it is.
  static func sum(_ target: JSONObject) -> String? {
    if let payment = vaultUse(target)?.payment {
      let isPlain =
        payment.total > 0 && payment.currency.wholeMatch(of: /[A-Z]{3}/) != nil
      return isPlain ? VaultWords.sum(payment) : nil
    }
    guard case .string(let total)? = target["total"],
      total.wholeMatch(of: /[0-9][0-9.,]{0,14} [A-Z]{3}/) != nil
    else { return nil }
    return total
  }

  private static func isOnX(_ target: JSONObject) -> Bool { target["channel"] == .string("x") }

  private static func send(_ target: JSONObject) -> String {
    if isOnX(target) {
      return target["edits"] != nil
        ? "Correct a post on X" : target["replyTo"] != nil ? "Answer a post on X" : "Post on X"
    }
    if target["to"] != nil { return "Send a mail" }
    if target["participants"] != nil { return "Send a text" }
    if target["conversation"] != nil { return "Post in Slack" }
    return "Send a message"
  }

  /// A pair that this version has no words for is named as it is, so nothing hides behind a friendly word.
  private static func other(_ content: ActionContent) -> String {
    let parts = content.tool.split(separator: ":").map(String.init)
    if parts.first == "mcp", parts.count >= 2 {
      let name = parts.count > 2 ? parts[2...].joined(separator: ":") : content.operation
      // The owner's name for it. The id may have been chosen by whoever wrote its configuration.
      if case .string(let label)? = content.target["label"], !label.isEmpty {
        return "Use “\(name)” of “\(label)”"
      }
      return "Use “\(name)” of the add-on “\(parts[1])”"
    }
    return "Do “\(content.operation)” with “\(content.tool)”"
  }

  /// "Post these 3 on X?", for a draft that goes out as several posts.
  static func question(_ approval: VerifiedApproval) -> String {
    guard let count = approval.series?.parts.count else { return question(approval.content) }
    return "Post these \(count) on X?"
  }
  static func act(_ approval: VerifiedApproval) -> String {
    approval.series.map { "Post all \($0.parts.count)" } ?? act(approval.content)
  }
  static func prompt(_ approval: VerifiedApproval) -> String {
    approval.series.map { "Post \($0.parts.count) posts on X" } ?? prompt(approval.content)
  }

  /// "Send this mail?"
  static func question(_ content: ActionContent) -> String {
    let words = title(content)
    // The name of an add-on's tool stays as it is.
    guard !words.contains("“"), let article = words.firstRange(of: /\ban?\b/) else {
      return words + "?"
    }
    return words.replacingCharacters(in: article, with: "this") + "?"
  }

  /// How long the line may be in the window in which the system asks for a face or a finger (L35, rule 22).
  static let longestPrompt = 80

  /// That line: what is done, and where or to whom. A long place loses its middle, for the end of an address says whose
  /// it is. All of it stands on the sheet.
  static func prompt(_ content: ActionContent) -> String {
    let words = MarkedText.legible(title(content))
    guard let place = place(content.target)?.words else { return cut(words, longestPrompt) }
    let room = longestPrompt - words.count - 2
    guard room >= 12 else { return cut(words, longestPrompt) }
    return "\(words): \(cut(MarkedText.legible(place), room))"
  }

  private static func cut(_ words: String, _ most: Int) -> String {
    guard words.count > most else { return words }
    let end = (most - 1) / 2
    return "\(words.prefix(most - 1 - end))…\(words.suffix(end))"
  }

  /// What stands on the button that signs it.
  static func act(_ content: ActionContent) -> String {
    switch (content.tool, content.operation) {
    case ("draft_message", "send"):
      if isOnX(content.target) {
        return content.target["edits"] != nil
          ? "Correct post" : content.target["replyTo"] != nil ? "Post answer" : "Post"
      }
      if content.target["to"] != nil { return "Send mail" }
      return content.target["participants"] != nil ? "Send text" : "Send message"
    case ("x", "delete_own"): return "Take back"
    case ("files_write", "write"): return "Write file"
    case ("files_write", "edit"): return "Change file"
    case ("files_write", "move"): return "Move file"
    case ("files_write", "trash"): return "Put in the Trash"
    case ("sheet", "create"): return "Make table"
    case ("sheet", "edit"): return "Change table"
    case ("sheet", "undo"): return "Take back"
    case ("doc", "create"): return "Make document"
    case ("doc", "edit"): return "Change document"
    case ("doc", "pdf"): return "Make PDF"
    case ("shell", "run"): return "Run once"
    case ("web_fetch", "fetch"): return "Open once"
    case ("web_search", _): return "Search once"
    case ("browser", "download"): return "Download"
    case ("sign_in", _): return "Sign in once"
    case ("mail", "label"): return "Label mail"
    case ("mail", "archive"): return "Archive mail"
    case ("mail", "leave_list"): return "Ask to leave"
    case ("calendar", "create"): return "Create event"
    case ("calendar", "update"): return "Change event"
    case ("calendar", "delete"): return "Delete event"
    case ("calendar", "respond"): return "Answer invitation"
    case ("slack", "react"): return "React"
    case ("slack", "delete_own"): return "Delete message"
    case ("reminders", "create"): return "Create reminder"
    case ("reminders", "update"): return "Change reminder"
    case ("notes", "create"): return "Create note"
    case ("notes", "append"): return "Add to note"
    case ("schedule", "create"): return "Create automation"
    case ("schedule", "update"): return "Change automation"
    case ("schedule", "enable"): return "Switch on"
    case ("bot_admin", "create"): return "Create bot"
    case ("buy", "checkout"): return sum(content.target).map { "Pay \($0)" } ?? "Pay once"
    default: return "Do this once"
    }
  }

  static func symbol(_ content: ActionContent) -> String {
    switch content.tool {
    case "draft_message", "mail": content.target["to"] == nil ? "bubble" : "envelope"
    case "files_write", "doc": "doc"
    case "sheet": "tablecells"
    case "shell": "terminal"
    case "sign_in": "key.horizontal"
    case "calendar": "calendar"
    case "reminders": "checklist"
    case "notes": "note.text"
    case "schedule": "repeat"
    case "buy": "cart"
    case "computer": "display"
    case "browser", "web_fetch", "web_search": "globe"
    default: "bolt"
    }
  }

  /// Where it happens or whom it reaches: the line right below the question. `key` is the field that this line says
  /// already, or nil when the field says more, such as the rest of an address.
  static func place(_ target: JSONObject) -> (words: String, key: String?)? {
    for key in ["to", "participants", "conversation", "chat"] {
      if let words = target[key].flatMap(value) { return (words, key) }
    }
    for key in ["origin", "url"] {
      guard case .string(let address)? = target[key], let host = URL(string: address)?.host()
      else { continue }
      return (host, address == "https://\(host)" ? key : nil)
    }
    if isVaultUse(target), let (words, isWhole) = UseWords.site(target) {
      return (words, isWhole ? "place" : nil)
    }
    for key in ["path", "calendar", "list", "folder"] {
      if let words = target[key].flatMap(value) { return (words, key) }
    }
    // A mailing list gives itself any name, so the line says where the request goes (R-632).
    if isOfConnector(target) || isMailingList(target) {
      return target["host"].flatMap(value).map { ($0, "host") }
    }
    return nil
  }

  /// Everybody in one field of a message, as they are signed. Empty for a field that is no plain list.
  static func people(_ target: JSONObject, in key: String?) -> [String] {
    guard let key, ["to", "cc", "bcc", "participants"].contains(key),
      case .array(let list)? = target[key]
    else { return [] }
    let people: [String] = list.compactMap { entry in
      if case .string(let handle) = entry { handle } else { nil }
    }
    return people.count == list.count ? people : []
  }

  /// One card and one yes for all of them, however many they are. Nil where one gets it.
  static func oneYes(_ target: JSONObject) -> String? {
    let count = ["to", "cc", "bcc", "participants"].reduce(0) {
      $0 + people(target, in: $1).count
    }
    return count > 1 ? oneYes(count) : nil
  }
  static func oneYes(_ count: Int) -> String {
    count == 2 ? "One yes sends it to both of them." : "One yes sends it to all \(count) of them."
  }

  private static func isVaultUse(_ target: JSONObject) -> Bool { vaultUse(target) != nil }

  private static func isMailingList(_ target: JSONObject) -> Bool {
    target["listName"] != nil && target["sender"] != nil && target["addressDigest"] != nil
  }

  /// A tool of a server, which names it by the owner's word, its host and who is signed in.
  private static func isOfConnector(_ target: JSONObject) -> Bool {
    target["toolDigest"] != nil && target["label"] != nil
  }

  /// "“Studio wiki” (wiki.example.com, signed in as sam@example.com)", or nil for what is no connector.
  static func connector(_ target: JSONObject) -> String? {
    guard isOfConnector(target), let label = target["label"].flatMap(value) else { return nil }
    let account = target["signedInAs"].flatMap(value).map { "signed in as \($0)" }
    let more = [target["host"].flatMap(value), account].compactMap(\.self).joined(separator: ", ")
    return more.isEmpty ? "“\(label)”" : "“\(label)” (\(more))"
  }

  /// "Create an event" inside a sentence.
  static func inSentence(_ words: String) -> String {
    words.prefix(1).lowercased() + words.dropFirst()
  }

  struct Field: Equatable, Identifiable {
    let id: String
    let name: String
    let value: String
  }

  private static let names: [(key: String, name: String)] = [
    ("to", "To"), ("cc", "Copy"), ("bcc", "Hidden copy"), ("participants", "To"),
    ("conversation", "In"), ("chat", "Chat"), ("subject", "Subject"), ("url", "Address"),
    ("origin", "Website"), ("path", "File"), ("from", "From"), ("command", "Command"),
    ("title", "Title"), ("start", "Start"), ("end", "End"), ("attendees", "Guests"),
    ("calendar", "Calendar"), ("location", "Place"), ("list", "List"), ("folder", "Folder"),
    ("total", "Total"), ("card", "Card"),
    ("label", "Service"), ("host", "Address"), ("signedInAs", "Signed in as"),
    ("listed", "In our list"),
    ("replyTo", "Answers"), ("edits", "Corrects the post"), ("follows", "Comes after"),
  ]

  /// The fields of an act, without the sum of a purchase: the question and the pill say it. No other act says its total.
  static func fields(_ content: ActionContent) -> [Field] {
    let saysSum =
      (content.tool, content.operation) == ("buy", "checkout") && sum(content.target) != nil
    return fields(content.target).filter { !saysSum || $0.id != "total" }
  }

  /// Every field of the target, the known ones first and with their names. None is left out.
  static func fields(_ target: JSONObject) -> [Field] {
    var names = Self.names
    if isMailingList(target) {
      names += [("sender", "Its mail came from"), ("listName", "The list calls itself")]
    }
    var shownElsewhere: Set = isOfConnector(target) ? ["channel"] : ["account", "channel"]
    if !attachments(target).isEmpty { shownElsewhere.insert("attachments") }
    if sender(target) != nil { shownElsewhere.insert("from") }
    // The number of the item and of its version. The sheet has its name, which is compared with the seal of just these.
    if let use = vaultUse(target) {
      shownElsewhere.formUnion(["item", "version", "fields"])
      // The question and the button have the sum, and what is bought stands in full among the words that are signed.
      if sum(target) != nil { shownElsewhere.insert("payment") }
      let names = use.fields.map(VaultWords.field).joined(separator: "\n")
      return [Field(id: "fields", name: "Fills in", value: names)]
        + fields(target.filter { !shownElsewhere.contains($0.key) })
    }
    let known = names.filter { !shownElsewhere.contains($0.key) }.compactMap { key, name in
      target[key].flatMap { time(key, $0) ?? answered(key, $0) ?? site(key, $0) ?? value($0) }
        .map { Field(id: key, name: name, value: $0) }
    }
    let rest = target.keys.sorted()
      .filter { key in !shownElsewhere.contains(key) && !names.contains { $0.key == key } }
      .compactMap { key in
        target[key].flatMap { value($0) }.map {
          Field(id: key, name: key.prefix(1).uppercased() + key.dropFirst(), value: $0)
        }
      }
    return known + rest
  }

  /// Whom a post on X answers, and which post. One that holds more is shown as it is.
  private static func answered(_ key: String, _ value: JSONValue) -> String? {
    guard key == "replyTo", case .object(let fields) = value, fields.count == 2,
      case .string(let author)? = fields["author"], case .string(let post)? = fields["postId"]
    else { return nil }
    return author.isEmpty ? "the post \(post)" : "@\(author), the post \(post)"
  }
  /// The website of an act by its name.
  private static func site(_ key: String, _ value: JSONValue) -> String? {
    guard key == "origin", case .string(let origin) = value, !origin.isEmpty else { return nil }
    return PlainPlace.site(origin)
  }

  /// A time in words. One that holds more than its known parts is shown as it is, so that nothing is left out.
  private static func time(_ key: String, _ value: JSONValue) -> String? {
    guard ["start", "end"].contains(key), case .object(let fields) = value,
      Set(fields.keys).isSubset(of: ["kind", "local", "timeZone", "date"])
    else { return nil }
    return LocalTime.whole(value)
  }

  /// What it is about, when, with whom and where, in one line: "Dentist, Tue 6 Jan, 14:00 – 14:30, Personal".
  static func about(_ content: ActionContent, payload: String?) -> String? {
    let target = content.target
    let named = ["title", "subject", "name", "command"].lazy.compactMap {
      target[$0].flatMap(value)
    }
    .first
    let when = LocalTime.range(target["start"] ?? .null, target["end"] ?? .null)
    let guests = target["attendees"].flatMap(value).map {
      "with " + $0.replacing("\n", with: ", ")
    }
    let place = place(target).map { $0.words.replacing("\n", with: ", ") }
    // Whom a message reaches is said before what it is about.
    let isSend = ["to", "participants", "conversation", "chat"].contains { target[$0] != nil }
    let what = named ?? (when.isEmpty ? firstLine(payload) : nil)
    let parts = isSend ? [place, what] : [what, when, guests, place]
    let words = parts.compactMap(\.self).filter { !$0.isEmpty }
    return words.isEmpty ? brief(target) : words.joined(separator: ", ")
  }

  /// The first line that says something: no "Hi Mara," and no mark of a change.
  static func firstLine(_ text: String?) -> String? {
    guard let text, !text.hasPrefix("--- "), !text.hasPrefix("@@") else { return nil }
    return text.split(whereSeparator: \.isNewline).lazy
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .first { !$0.isEmpty && !isGreeting($0) }
  }

  /// A short line that ends with a comma or a mark stands over a letter: "Hi Mara," or "Dear Dr Holt:".
  static func isGreeting(_ line: String) -> Bool {
    line.count <= 40 && [",", ":", "!"].contains(line.suffix(1))
      && line.split(separator: " ").count <= 5
  }

  /// Nil for what is empty, so that no line says nothing.
  static func value(_ value: JSONValue) -> String? {
    switch value {
    case .null: return nil
    case .string(let text): return text.isEmpty ? nil : text
    case .bool(let on): return on ? "Yes" : "No"
    case .integer(let number): return String(number)
    case .array(let list):
      let lines = list.compactMap(self.value)
      return lines.isEmpty ? nil : lines.joined(separator: "\n")
    case .object(let fields):
      let lines = fields.keys.sorted().compactMap { key in
        fields[key].flatMap(self.value).map { "\(key): \($0)" }
      }
      return lines.isEmpty ? nil : lines.joined(separator: "\n")
    default: return "\(value)"
    }
  }

  /// Nil for a connector, whose account has a mere number here: `fields` names it by what the owner knows.
  static func account(_ target: JSONObject) -> String? {
    isOfConnector(target) || isVaultUse(target)
      ? nil : sender(target) ?? target["account"].flatMap(value)
  }

  /// From whom a mail goes, in place of the number of its account. Nil when anything else stands there: `fields` has it
  /// then, as it is.
  private static func sender(_ target: JSONObject) -> String? {
    guard case .object(let from)? = target["from"], case .string(let address)? = from["address"],
      !address.isEmpty, Set(from.keys).isSubset(of: ["address", "name"])
    else { return nil }
    switch from["name"] {
    case nil: return address
    case .string(let name)?: return name.isEmpty ? address : "\(name)\n\(address)"
    default: return nil
    }
  }

  /// Every attachment. When one of them holds anything else than name, digest and size this is empty, and `fields` has
  /// all of them as they are.
  static func attachments(_ target: JSONObject) -> [SignedAttachment] {
    guard case .array(let list)? = target["attachments"] else { return [] }
    let files = list.compactMap(attachment)
    return files.count == list.count ? files : []
  }

  private static func attachment(_ item: JSONValue) -> SignedAttachment? {
    guard case .object(let fields) = item, case .string(let name)? = fields["name"],
      case .string(let sha)? = fields["sha256"]
    else { return nil }
    switch (fields.count, fields["size"]) {
    case (2, nil): return SignedAttachment(name: name, sha256: sha)
    case (3, .integer(let size)?): return SignedAttachment(name: name, sha256: sha, size: Int(size))
    default: return nil
    }
  }

  /// The one line of a target that tells most, for a row in a thread.
  static func brief(_ target: JSONObject) -> String? {
    guard let field = fields(target).first else { return nil }
    let speaksForItself = ["to", "participants", "url", "origin", "path", "command", "title"]
    return speaksForItself.contains(field.id) ? field.value : "\(field.name): \(field.value)"
  }

  /// The first words of what would be written or sent.
  static func excerpt(_ payload: String?) -> String? {
    let lines = payload?.split(whereSeparator: \.isNewline).prefix(3).map {
      $0.trimmingCharacters(in: .whitespaces)
    }
    return lines.flatMap { $0.isEmpty ? nil : $0.joined(separator: "\n") }
  }

  static func machine(_ name: String) -> String { name == "host" ? "your Mac" : name }
}
