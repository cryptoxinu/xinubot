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

  /// Everything that is signed and that the owner can judge. With `saysCovers` also what the permission covers and what
  /// not, for a sheet without switches for it.
  static func lines(
    _ grant: GrantBody, bot: String?, now: Date, saysCovers: Bool
  ) -> [String] {
    let end = Words.moment(Date(millis: grant.notAfter), now: now)
    var lines = [
      "\(what(grant)) \(subject(grant.subject))",
      "Only \(bot ?? grant.bot), in \(Words.space(grant.space))",
      grant.scope == .task ? "For this task only, and no longer than until \(end)" : "Until \(end)",
    ]
    if let uses = grant.maxUses { lines.append(uses == 1 ? "Once" : "At most \(uses) times") }
    if let source = grant.codeSource { lines.append("Code from \(source)") }
    if saysCovers {
      lines.append(
        grant.coversTainted
          ? sentence(.tainted)
          : "Not when the bot has read text from outside, such as a mail or a website")
      lines.append(
        grant.coversDisclosure
          ? sentence(.disclosure) : "Not when private information would leave with it")
    }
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
