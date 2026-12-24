import Foundation
import Look
import XinuProtocol

/// What an action does, in words made here from its tool, operation and target. A bot's own description never gets on
/// the signing sheet.
enum ActionWords {
  static func title(_ content: ActionContent) -> String {
    switch (content.tool, content.operation) {
    case ("draft_message", "send"): return send(content.target)
    case ("files_write", "write"): return "Write a file"
    case ("files_write", "edit"): return "Change a file"
    case ("files_write", "move"): return "Move a file"
    case ("files_write", "trash"): return "Put a file in the Trash"
    case ("shell", "run"): return "Run a command"
    case ("web_fetch", "fetch"): return "Open a web address"
    case ("web_search", _): return "Search the web"
    case ("browser", "act"): return "Act on a website"
    case ("browser", "download"): return "Download a file"
    case ("sign_in", _): return "Use a saved sign-in"
    case ("mail", "label"): return "Label mail"
    case ("mail", "archive"): return "Archive mail"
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
    case ("computer", "act"): return "Control your Mac"
    default: return other(content)
    }
  }

  private static func send(_ target: JSONObject) -> String {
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
      return "Use “\(name)” of the add-on “\(parts[1])”"
    }
    return "Do “\(content.operation)” with “\(content.tool)”"
  }

  struct Field: Equatable, Identifiable {
    let id: String
    let name: String
    let value: String
  }

  private static let names: [(key: String, name: String)] = [
    ("to", "To"), ("cc", "Copy"), ("bcc", "Hidden copy"), ("participants", "To"),
    ("conversation", "Conversation"), ("chat", "Chat"), ("subject", "Subject"), ("url", "Address"),
    ("origin", "Website"), ("path", "File"), ("from", "From"), ("command", "Command"),
    ("title", "Title"), ("start", "Start"), ("end", "End"), ("attendees", "Guests"),
    ("calendar", "Calendar"), ("location", "Place"), ("list", "List"), ("folder", "Folder"),
  ]

  /// Every field of the target, the known ones first and with their names. None is left out.
  static func fields(_ target: JSONObject) -> [Field] {
    let shownElsewhere: Set = ["account", "attachments", "channel"]
    let known = names.compactMap { key, name in
      target[key].flatMap { value($0) }.map { Field(id: key, name: name, value: $0) }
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

  struct Place: Equatable {
    /// Which field of the target it is.
    let field: String
    let words: String
    /// There is no more to the address than this.
    let isWhole: Bool
  }

  /// The site that the act goes to, without "https://". Any other kind of address is never shortened.
  static func place(_ target: JSONObject) -> Place? {
    for key in ["origin", "url"] {
      guard case .string(let text)? = target[key] else { continue }
      guard let url = URL(string: text), url.scheme == "https", url.user() == nil,
        let host = url.host(), text.hasPrefix("https://" + host)
      else { return nil }
      let rest = text.dropFirst(("https://" + host).count)
      return Place(field: key, words: host, isWhole: rest.isEmpty || rest == "/")
    }
    return nil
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

  static func account(_ target: JSONObject) -> String? { target["account"].flatMap(value) }

  /// Name and digest of every attachment.
  static func attachments(_ target: JSONObject) -> [SignedAttachment] {
    guard case .array(let list)? = target["attachments"] else { return [] }
    return list.compactMap { item in
      guard case .object(let fields) = item, case .string(let name)? = fields["name"],
        case .string(let sha)? = fields["sha256"]
      else { return nil }
      return SignedAttachment(name: name, sha256: sha)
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

  static func machine(_ name: String) -> String { name == "host" ? "Your Mac" : name }

  /// Hosts in the target, to warn about look-alike letters.
  static func hosts(_ target: JSONObject) -> [String] {
    ["url", "origin"].compactMap { key in
      guard case .string(let text)? = target[key] else { return nil }
      return URL(string: text)?.host()
    }
      + ["to", "cc", "bcc"].flatMap { key -> [String] in
        guard case .array(let list)? = target[key] else { return [] }
        return list.compactMap { item in
          guard case .string(let address) = item, let at = address.lastIndex(of: "@")
          else { return nil }
          return String(address[address.index(after: at)...])
        }
      }
  }
}
