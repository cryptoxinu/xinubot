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

  static func lines(_ grant: GrantBody, bot: String?, now: Date) -> [String] {
    var lines = [
      "\(what(grant)) \(subject(grant.subject))",
      "Only \(bot ?? grant.bot), in \(Words.space(grant.space))",
      grant.scope == .task
        ? "For this task only" : "Until \(Words.moment(Date(millis: grant.notAfter), now: now))",
    ]
    if let uses = grant.maxUses { lines.append(uses == 1 ? "Once" : "At most \(uses) times") }
    if let source = grant.codeSource { lines.append("Code from \(source)") }
    return lines
  }

  static func sentence(_ kind: GrantSwitch) -> String {
    switch kind {
    case .tainted: "Also when the bot has read text from outside, such as a mail or a website"
    case .disclosure: "Also when private information would leave with it"
    case .unknown(let name): name
    }
  }
}
