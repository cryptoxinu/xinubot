import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// A standing permission in full sentences. Both the approval sheet and the renewal use them.
enum GrantWords {
  static func what(_ grant: GrantBody) -> String { what(grant.tool, grant.operation) }

  static func what(_ tool: String, _ operation: String) -> String {
    ActionWords.title(
      ActionContent(
        tool: tool, operation: operation, bot: "", space: "", machine: "", binding: 0, target: [:],
        payloadSha256: ""))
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
    case .job(let job): "for the job “\(job.name)” of \(job.bot)"
    case .packages(let packages): "for the packages of the list \(packages.digest)"
    case .recipients(let set):
      "to exactly \(set.handles.joined(separator: ", ")), from \(set.account)"
    case .errand(let errand): "for the errand \(errand.digest)"
    case .people(let people):
      "to any of \(people.handles.joined(separator: ", ")), from \(people.account)"
    case .domain(let domain): "to anyone at \(domain.domain), from \(domain.account)"
    case .contactsGroup(let group):
      "to anyone in your contacts group “\(group.group)”, from \(group.account)"
    case .wroteFirst(let first): "to whoever wrote to you first, from \(first.account)"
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
    if let most = grant.perDay {
      lines.append("At most \(most) a day")
    } else if grant.mandateId != nil, grant.maxUses == nil {
      lines.append("Any number a day")
    }
    if let most = grant.sameText {
      lines.append("The same text to at most \(most) \(most == 1 ? "person" : "people") a day")
    }
    if let errand = grant.errand {
      let end = Words.moment(Date(millis: errand.notAfter), now: now)
      lines.append(
        "For the errand \(errand.digest), at most \(errand.submits) last steps, until \(end)")
    }
    // `sameText` says its number above.
    lines += (grant.covers ?? []).filter { $0 != .sameText || grant.sameText == nil }.map(sentence)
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

  /// What would be asked each time without this permission.
  static func sentence(_ condition: Condition) -> String {
    switch condition {
    case .automation: "Also to make or change an automation"
    case .package: "Also with packages that were not used before"
    case .firstContact: "Also to somebody nothing was ever sent to"
    case .severalPeople: "Also to more than one person at once"
    case .group: "Also to a group"
    case .invitation: "Also to answer an invitation or change who is invited"
    case .text: "Also as a text message"
    case .sameText: "Also the same text to many people"
    case .desktopCommit: "Also the step in an app that sends, deletes or confirms"
    case .bulkTrash: "Also to move many things to the Trash at once"
    case .errand: "Also the last step of an errand on a site"
    case .newBot: "Also to make a new bot"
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
