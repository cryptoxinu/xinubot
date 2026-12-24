import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// A standing permission in full sentences. Both the approval sheet and the renewal use them.
enum GrantWords {
  static func what(_ grant: GrantBody) -> String {
    let content = ActionContent(
      tool: grant.tool, operation: grant.operation, bot: grant.bot, space: grant.space,
      machine: "", binding: grant.binding, target: [:], payloadSha256: "")
    return ActionWords.title(content)
  }

  static func subject(_ subject: Subject) -> String {
    switch subject {
    case .contact(let contact): "to \(contact.handle), from \(contact.account)"
    case .conversation(let place):
      place.recipients.map {
        "in one conversation with \($0.joined(separator: ", ")), from \(place.account)"
      } ?? "in the conversation \(place.conversation), from \(place.account)"
    case .site(let site): "on \(site.origin)"
    case .folder(let folder): "in the folder \(folder.folderId)"
    case .command(let command):
      "for commands that start with “\(command.prefix.joined(separator: " "))”"
    case .account(let account): "with the account \(account.account)"
    case .app(let app): "in the app \(app.bundleId)"
    }
  }

  /// "Always do this at shop.example?"
  static func question(_ content: ActionContent, _ subject: Subject) -> String {
    if case .site = subject {
      return always(subject).replacing("Always", with: "Always do this", maxReplacements: 1) + "?"
    }
    return "Always \(ActionWords.inSentence(ActionWords.title(content)))?"
  }

  /// The line on the sheet that leads to the whole permission.
  static func always(_ subject: Subject) -> String {
    switch subject {
    case .contact(let contact): "Always to \(contact.handle)"
    case .conversation: "Always in this conversation"
    case .site(let site): "Always at \(URL(string: site.origin)?.host() ?? site.origin)"
    case .folder: "Always in this folder"
    case .command(let command): "Always for “\(command.prefix.joined(separator: " "))”"
    case .account(let account): "Always with \(account.account)"
    case .app(let app): "Always in \(app.bundleId)"
    }
  }

  /// Everything that a permission says, each with its name.
  static func fields(_ grant: GrantBody, bot: String?, now: Date) -> [ActionWords.Field] {
    let place = subject(grant.subject)
    let uses = grant.maxUses.map { $0 == 1 ? "Once" : "\($0) times" }
    let pairs: [(String, String?)] = [
      ("Who", "\(bot ?? grant.bot), and no other bot, in \(Words.space(grant.space))"),
      ("What", what(grant)), ("Where", place.prefix(1).uppercased() + place.dropFirst()),
      (
        "Until",
        grant.scope == .task
          ? "This task ends" : Words.moment(Date(millis: grant.notAfter), now: now)
      ), ("At most", uses), ("Code from", grant.codeSource),
    ]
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
