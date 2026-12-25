import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// A standing permission in full sentences. Both the approval sheet and the renewal use them.
enum GrantWords {
  /// `target`: of the act that asked. A connector stands there with the owner's name for it.
  static func what(_ grant: GrantBody, target: JSONObject = [:]) -> String {
    if let server = told(grant, target) { return "Send what it has read to \(server)" }
    let content = ActionContent(
      tool: grant.tool, operation: grant.operation, bot: grant.bot, space: grant.space,
      machine: "", binding: grant.binding, target: target, payloadSha256: "")
    return ActionWords.title(content)
  }

  /// The server of a permission that is about telling it things, for all its tools that only read. Else nil.
  private static func told(_ grant: GrantBody, _ target: JSONObject) -> String? {
    guard grant.operation == "disclose", grant.tool.hasPrefix("mcp:") else { return nil }
    return ActionWords.connector(target) ?? "the add-on “\(grant.tool.dropFirst(4))”"
  }

  static func subject(_ subject: Subject) -> String {
    switch subject {
    case .contact(let contact): "to \(contact.handle), from \(contact.account)"
    case .conversation(let place):
      // Its id is what the permission holds on to. Two talks can have the same people.
      "in the conversation \(place.conversation)"
        + (place.recipients.map { " with \($0.joined(separator: ", "))" } ?? "")
        + ", from \(place.account)"
    case .site(let site): "on \(site.origin)"
    case .folder(let folder): "in the folder \(folder.folderId)"
    case .command(let command):
      "for commands that start with “\(command.prefix.joined(separator: " "))”"
    case .account(let account): "with the account \(account.account)"
    case .app(let app): "in the app \(app.bundleId)"
    }
  }

  /// "Always do this at shop.example?"
  static func question(_ content: ActionContent, _ grant: GrantBody) -> String {
    if case .site = grant.subject {
      return always(grant).replacing("Always", with: "Always do this", maxReplacements: 1) + "?"
    }
    if let server = told(grant, content.target) {
      return "Always let it send what it has read to \(server)?"
    }
    return "Always \(ActionWords.inSentence(ActionWords.title(content)))?"
  }

  /// The line on the sheet that leads to the whole permission.
  static func always(_ grant: GrantBody, target: JSONObject = [:]) -> String {
    if let server = told(grant, target) { return "Always let it tell \(server) what it has read" }
    switch grant.subject {
    case .contact(let contact): return "Always to \(contact.handle)"
    case .conversation: return "Always in this conversation"
    case .site(let site): return "Always at \(URL(string: site.origin)?.host() ?? site.origin)"
    case .folder: return "Always in this folder"
    case .command(let command): return "Always for “\(command.prefix.joined(separator: " "))”"
    case .account(let account):
      return "Always with \(ActionWords.connector(target) ?? account.account)"
    case .app(let app): return "Always in \(app.bundleId)"
    }
  }

  /// Everything that is signed and that the owner can judge, each with its name. With `saysCovers` also what the
  /// permission covers and what not, for a sheet without switches for it.
  static func fields(
    _ grant: GrantBody, target: JSONObject = [:], bot: String?, now: Date, saysCovers: Bool
  ) -> [ActionWords.Field] {
    let place = subject(grant.subject)
    let end = Words.moment(Date(millis: grant.notAfter), now: now)
    var pairs: [(String, String?)] = [
      ("Who", "\(bot ?? grant.bot), and no other bot, in \(Words.space(grant.space))"),
      ("What", what(grant, target: target)),
      ("Service", ActionWords.connector(target)),
      ("Where", place.prefix(1).uppercased() + place.dropFirst()),
      (
        "Until",
        grant.scope == .task ? "For this task only, and no longer than until \(end)" : end
      ), ("At most", grant.maxUses.map { $0 == 1 ? "Once" : "\($0) times" }),
      ("Code from", grant.codeSource),
      ("Changes", grant.toolDigest.map { _ in "It ends as soon as the service changes this tool" }),
    ]
    if saysCovers {
      pairs.append(
        (
          "Text from outside",
          grant.coversTainted
            ? sentence(.tainted)
            : "Not when the bot has read text from outside, such as a mail or a website"
        ))
      pairs.append(
        (
          "Private",
          grant.coversDisclosure
            ? sentence(.disclosure) : "Not when private information would leave with it"
        ))
    }
    return pairs.compactMap { name, value in
      value.map { ActionWords.Field(id: name, name: name, value: $0) }
    }
  }

  static func sentence(_ kind: GrantSwitch) -> String {
    switch kind {
    case .tainted: "Also when the bot has read text from outside, such as a mail or a website"
    case .disclosure: "Also when private information would leave with it"
    case .unknown(let name): name
    }
  }
}
