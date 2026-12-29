import Foundation
import XinuCards
import XinuProtocol
import XinuVerify

/// A standing permission in full sentences. Both the approval sheet and the renewal use them.
enum GrantWords {
  /// `target`: of the act that asked. A connector stands there with the owner's name for it.
  static func what(_ grant: GrantBody, target: JSONObject = [:]) -> String {
    what(grant.tool, grant.operation, target: target)
  }

  static func what(_ tool: String, _ operation: String, target: JSONObject = [:]) -> String {
    if let server = told(tool, operation, target) { return "Send what it has read to \(server)" }
    return ActionWords.title(
      ActionContent(
        tool: tool, operation: operation, bot: "", space: "", machine: "", binding: 0,
        target: target, payloadSha256: ""))
  }

  /// The server of a permission that is about telling it things, for all its tools that only read. Else nil.
  private static func told(
    _ tool: String, _ operation: String, _ target: JSONObject
  ) -> String? {
    guard operation == "disclose", tool.hasPrefix("mcp:") else { return nil }
    return ActionWords.connector(target) ?? "the add-on “\(tool.dropFirst(4))”"
  }

  /// Give the address the full line before allowing breaks within it.
  static func renewalSummary(_ grant: GrantBody) -> String {
    let action = what(grant)
    return switch grant.subject {
    case .account(let account): "\(action) with this account\n\(account.account)"
    case .site(let site): "\(action)\n\(PlainPlace.site(site.origin))"
    case .wroteFirst(let first): "\(action) to whoever wrote to you first, from\n\(first.account)"
    default: "\(action) \(subject(grant.subject))"
    }
  }

  static func renewalLabel(_ grant: GrantBody, bot: String?) -> String {
    let act = ActionWords.inSentence(what(grant))
    return MarkedText.legible(
      "Renew permission for \(bot ?? grant.bot) to \(act) \(subject(grant.subject))")
  }

  static func subject(_ subject: Subject) -> String {
    switch subject {
    case .contact(let contact): "to \(contact.handle), from \(contact.account)"
    case .conversation(let place):
      // Its id is what the permission holds on to. Two talks can have the same people.
      "in the conversation \(place.conversation)"
        + (place.recipients.map { " with \($0.joined(separator: ", "))" } ?? "")
        + ", from \(place.account)"
    case .site(let site): "on \(PlainPlace.site(site.origin))"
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
    case .calendar(let place):
      "in the calendar “\(place.name)”, with \(place.account)\n\(seen(place))"
    case .people(let people):
      "to any of \(people.handles.joined(separator: ", ")), from \(people.account)"
    case .domain(let domain): "to anyone at \(domain.domain), from \(domain.account)"
    case .contactsGroup(let group):
      "to anyone in your contacts group “\(group.group)”, from \(group.account)"
    case .wroteFirst(let first): "to whoever wrote to you first, from \(first.account)"
    }
  }

  /// Who is in a group of contacts now, and what becomes of it later (R-630). Nil: the address book did not answer.
  static func inGroup(_ count: GroupCount?) -> String {
    let later = "Whoever you add to it later is reached too, and you hear of each of them."
    guard let count else { return "Your address book does not answer right now. \(later)" }
    let people =
      switch count.people {
      case 0: "Nobody"
      case 1: "1 person"
      default: "\(count.people) people"
      }
    let left = count.unreached ?? 0
    let unreached =
      left == 0
      ? ""
      : " \(left) of them \(left == 1 ? "is" : "are") not reached, for want of an address that is theirs alone."
    return "\(people).\(unreached) \(later)"
  }

  /// For whom a permission for a calendar holds. It is signed for these and for nobody who comes to them later.
  static func seen(_ place: CalendarSubject) -> String {
    let names = place.readers.joined(separator: ", ")
    return switch place.audience {
    case .onlyOwner: "As long as nobody else can see it"
    case .shared: "As long as nobody can see it but you and \(names)"
    case .unknown:
      names.isEmpty
        ? "The service does not say who else can see it"
        : "The service does not say who can see it beside \(names)"
    }
  }

  /// "Always do this at shop.example?"
  static func question(_ content: ActionContent, _ grant: GrantBody) -> String {
    if case .site = grant.subject {
      return always(grant).replacing("Always", with: "Always do this", maxReplacements: 1) + "?"
    }
    if let server = told(grant.tool, grant.operation, content.target) {
      return "Always let it send what it has read to \(server)?"
    }
    return "Always \(ActionWords.inSentence(ActionWords.title(content)))?"
  }

  /// The line on the sheet that leads to the whole permission.
  static func always(_ grant: GrantBody, target: JSONObject = [:]) -> String {
    if let server = told(grant.tool, grant.operation, target) {
      return "Always let it tell \(server) what it has read"
    }
    return switch grant.subject {
    case .contact(let contact): "Always to \(contact.handle)"
    case .conversation: "Always in this conversation"
    case .site(let site): "Always at \(URL(string: site.origin)?.host() ?? site.origin)"
    case .folder: "Always in this folder"
    case .command(let command): "Always for “\(command.prefix.joined(separator: " "))”"
    case .account(let account):
      "Always with \(ActionWords.connector(target) ?? account.account)"
    case .app(let app): "Always in \(app.bundleId)"
    case .job(let job): "Always for “\(job.name)”"
    case .packages: "Always for these packages"
    case .recipients, .people: "Always to these people"
    case .errand: "Always for this errand"
    case .calendar(let place): "Always in “\(place.name)”"
    case .domain(let domain): "Always to anyone at \(domain.domain)"
    case .contactsGroup(let group): "Always to your group “\(group.group)”"
    case .wroteFirst: "Always to whoever wrote to you first"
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
      ("What", what(grant, target: target)), ("Without you", withoutSend(grant)),
      ("Service", ActionWords.connector(target)),
      ("Where", place.prefix(1).uppercased() + place.dropFirst()),
      (
        "Until",
        grant.scope == .task ? "For this task only, and no longer than until \(end)" : end
      ), ("At most", grant.maxUses.map { $0 == 1 ? "Once" : "\($0) times" }),
      (often, often(grant)),
      (
        "Same text",
        grant.sameText.map {
          "The same text to at most \($0) \($0 == 1 ? "person" : "people") a day"
        }
      ),
      (
        "Errand",
        grant.errand.map {
          let end = Words.moment(Date(millis: $0.notAfter), now: now)
          return "\($0.digest), at most \($0.submits) last steps, until \(end)"
        }
      ),
      // `sameText` says its number above.
      (
        "Also",
        lines(
          (grant.covers ?? []).filter { $0 != .sameText || grant.sameText == nil }.map(sentence))
      ), ("Code from", grant.codeSource),
      ("Changes", grant.toolDigest.map { _ in "It ends as soon as the service changes this tool" }),
    ]
    if saysCovers {
      let covers = Self.covers(grant)
      // A permission to tell a service things has one sentence for both.
      if covers.count == 1 {
        pairs.append(("What may go along", covers[0]))
      } else {
        pairs += [("Text from outside", covers[0]), ("Private", covers[1])]
      }
    }
    return pairs.compactMap { name, value in
      value.map { ActionWords.Field(id: name, name: name, value: $0) }
    }
  }

  /// What a permission to send does, and what it does not. `proto/fixtures/access-words.json` holds it for both sides, and
  /// a test of the daemon holds that file against what really goes out.
  static let sends =
    "A message that this covers goes out without your Send. A draft that Xinu Bot is unsure of still waits for you, and so does what always needs your signature."
  private static func withoutSend(_ grant: GrantBody) -> String? {
    grant.tool == "draft_message" && grant.operation == "send" ? sends : nil
  }

  /// The name of the number of the day, which the owner can change where it is drawn anew.
  static let often = "How often"

  /// A term of a sheet without a number says so, for nothing else would.
  private static func often(_ grant: GrantBody) -> String? {
    if let most = grant.perDay { return "At most \(most) a day" }
    return grant.mandateId != nil && grant.maxUses == nil ? "Any number a day" : nil
  }

  private static func lines(_ all: [String]) -> String? {
    all.isEmpty ? nil : all.joined(separator: "\n")
  }

  /// What the permission does with outside text and with private information, a sentence each. They say what the policy
  /// of the daemon does, which `proto/fixtures/permission-words.json` holds for both sides.
  static func covers(_ grant: GrantBody) -> [String] {
    if grant.operation == "disclose", grant.tool.hasPrefix("mcp:") {
      return [
        "It may tell this service what the bot has read, also private information and outside text. What else the service does isn’t part of this permission."
      ]
    }
    let outside =
      grant.coversTainted
      ? "It also works after the bot has read outside text, such as email or a web page."
      : "It asks you first once the bot has read outside text, such as email or a web page."
    if grant.coversDisclosure { return [outside, "It may send private information along."] }
    return [
      outside,
      reachesPeople(grant.subject)
        ? "It asks you first before private information from another conversation or app leaves with it, if you haven’t ordered that yourself. Everyday things that it remembers can go along."
        : "It asks you first before private information from elsewhere leaves with it, if you haven’t ordered that yourself.",
    ]
  }

  /// A message goes to somebody. What the bot remembers of everyday things may stand in one (R-023).
  private static func reachesPeople(_ subject: Subject) -> Bool {
    switch subject {
    case .contact, .conversation, .recipients, .people, .domain, .contactsGroup, .wroteFirst: true
    default: false
    }
  }

  /// What would be asked each time without this permission.
  static func sentence(_ condition: Condition) -> String {
    switch condition {
    case .automation: "To make or change an automation"
    case .package: "With packages that were not used before"
    case .firstContact: "To somebody nothing was ever sent to"
    case .severalPeople: "To more than one person at once"
    case .group: "To a group"
    case .invitation: "To invite people, or to change an event with others in it"
    case .text: "As a text message"
    case .sameText: "The same text to many people"
    case .desktopCommit: "The step in an app that sends, deletes or confirms"
    case .bulkTrash: "To move many things to the Trash at once"
    case .bulkMove: "To move many files at once"
    case .errand: "The last step of an errand on a site"
    case .newBot: "To make a new bot"
    case .sharedCalendar: "In a calendar that others can see"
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
