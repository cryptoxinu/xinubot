import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// One standing permission in plain words: who may do what, where, until when, and what became of taking it back.
struct PermissionWords: Equatable {
  /// Where the owner's "Take back" is.
  enum Step: Equatable {
    case stands
    /// On its way to a Mac that is there.
    case goes
    /// The Mac cannot be reached. Until it can, the bots may still use it.
    case waits
    /// It did not get there, and goes only with a new tap.
    case notSent
  }

  let symbol: String
  let title: String
  let lines: [String]
  let step: Step
  /// The bots can use it now, unlike one that is on hold.
  private let counts: Bool

  init(
    _ grant: StandingGrants.Grant, bots: [BotFace], taken: OutboxState?, isLive: Bool, now: Date
  ) {
    step =
      switch taken {
      case nil: .stands
      case .queued, .sending, .accepted: isLive ? .goes : .waits
      case .held, .refused, .expired, .kept: .notSent
      }
    counts = grant.counts
    let hold = grant.counts ? nil : "On hold: your bots cannot use it right now."
    guard let signed = grant.signed else {
      symbol = "checkmark.shield"
      title = grant.words ?? "A permission that this version of the app cannot read."
      lines = [Self.end(grant.notAfter, isTask: false, now), hold].compactMap(\.self)
      return
    }
    let bot = bots.first { $0.slug == signed.bot }?.name ?? Words.space(signed.bot)
    symbol = ActionWords.symbol(
      ActionContent(
        tool: signed.tool, operation: signed.operation, bot: signed.bot, space: signed.space,
        machine: "", binding: signed.binding, target: [:], payloadSha256: ""))
    // The name that the owner gave a connector is not in what they signed.
    let target: JSONObject =
      signed.tool.hasPrefix("mcp:") ? grant.place.map { ["label": .string($0)] } ?? [:] : [:]
    title = "\(bot) may \(ActionWords.inSentence(GrantWords.what(signed, target: target)))"
    let place = Self.subject(signed.subject, grant.place)
    let uses = signed.maxUses.map { most in
      let most = most == 1 ? "Once" : "At most \(most) times"
      let used = grant.uses ?? 0
      return used == 0 ? "\(most)." : "\(most), used \(used) so far."
    }
    lines = [
      // The account begins a line of its own, so that its address is not broken in two.
      "\(place.prefix(1).uppercased() + place.dropFirst()), in \(Words.space(signed.space))."
        .replacing(", from ", with: "\nFrom "),
      Self.end(grant.notAfter, isTask: signed.scope == .task, now), uses,
      signed.coversTainted ? GrantWords.sentence(.tainted) + "." : nil,
      signed.coversDisclosure ? GrantWords.sentence(.disclosure) + "." : nil,
      Self.more(signed), hold,
    ].compactMap(\.self)
  }

  /// The numbers of a term, and what would be asked each time without it. Each is a sentence on a line of its own.
  private static func more(_ signed: GrantBody) -> String? {
    var all: [String] = []
    if let most = signed.perDay { all.append("At most \(most) a day.") }
    if let most = signed.sameText {
      all.append("The same text to at most \(most) \(most == 1 ? "person" : "people") a day.")
    }
    if case .calendar(let calendar) = signed.subject { all.append(GrantWords.seen(calendar) + ".") }
    for condition in signed.covers ?? [] where condition != .sameText || signed.sameText == nil {
      all.append(GrantWords.sentence(condition) + ".")
    }
    return all.isEmpty ? nil : all.joined(separator: "\n")
  }

  /// As the sheet says it, with names in place of ids.
  private static func subject(_ subject: Subject, _ place: String?) -> String {
    let from = place.map { ", from \($0)" } ?? ""
    return switch subject {
    case .contact(let contact): "to \(contact.handle)\(from)"
    case .conversation(let talk):
      "in one conversation\(talk.recipients.map { " with \($0.formatted())" } ?? "")\(from)"
    case .folder: place.map { "in the folder “\($0)”" } ?? "in one folder"
    case .account: place.map { "with \($0)" } ?? "with one account"
    case .people(let people): "to any of \(people.handles.formatted(.list(type: .or)))\(from)"
    case .recipients(let set): "to exactly \(set.handles.formatted())\(from)"
    case .domain(let domain): "to anyone at \(domain.domain)\(from)"
    case .contactsGroup(let group): "to anyone in your contacts group “\(group.group)”\(from)"
    case .wroteFirst: "to whoever wrote to you first\(from)"
    case .packages: "for one list of packages"
    case .errand: "for one errand"
    case .calendar(let calendar): "in the calendar “\(calendar.name)”\(from)"
    case .site, .command, .app, .job: GrantWords.subject(subject)
    }
  }

  private static func end(_ at: Millis?, isTask: Bool, _ now: Date) -> String? {
    guard let at else { return nil }
    let end = Words.moment(Date(millis: at), now: now)
    return isTask ? "For one task only, and no longer than until \(end)." : "Until \(end)."
  }

  /// What the owner has to know once they tapped.
  var after: String? {
    switch step {
    case .stands: nil
    case .goes: "Taking it back"
    case .waits:
      "Not taken back yet. It ends once your Mac can be reached."
        + (counts ? " Until then your bots can still use it." : "")
    case .notSent:
      "Taking this back did not work. The permission is still there, "
        + (counts ? "and your bots can use it. Try again." : "but on hold. Try again.")
    }
  }
}

/// The standing permissions of all bots, each with the one tap that ends it.
struct Permissions: View {
  let grants: [StandingGrants.Grant]
  let taken: [GrantId: OutboxState]
  let bots: [BotFace]
  let isLive: Bool
  let now: Date
  let takeBack: (GrantId) -> Void

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(grants) { grant in
        card(
          PermissionWords(
            grant, bots: bots, taken: taken[grant.id], isLive: isLive, now: now), grant.id)
      }
    }
  }

  private func card(_ words: PermissionWords, _ id: GrantId) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        words.symbol, title: Text(address: MarkedText.attributed(words.title)),
        line: words.lines.isEmpty
          ? nil : Text(address: MarkedText.attributed(words.lines.joined(separator: "\n"))))
      if let after = words.after {
        Text(after).font(Letters.second).foregroundStyle(Tint.ink)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("permission.after")
      }
      if [.stands, .notSent].contains(words.step) {
        Acts {
          EmptyView()
        } main: {
          Pill("Take back", .pale, id: "permission.takeback") { takeBack(id) }
            .accessibilityLabel(Text("Take back: \(words.title)"))
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("permission.\(id)")
  }
}
