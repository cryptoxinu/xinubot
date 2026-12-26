import Foundation
import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

/// What the owner allows one bot for one person or one site, before the Mac has written it down.
struct Allowance: Equatable {
  enum Whom: Equatable { case person, site }

  var whom = Whom.person
  var bot: Slug
  var space: Slug
  /// The account that the messages go out from.
  var account: AccountId?
  var person = ""
  var site = ""
  /// Both are off until the owner turns them on.
  var tainted = false
  var disclosure = false

  /// The address of the site alone: no path, no name and no password in it.
  static func origin(_ typed: String) -> String? {
    let typed = typed.trimmingCharacters(in: .whitespaces)
    guard !typed.isEmpty, !typed.contains(where: \.isWhitespace),
      let url = URL(string: typed.contains("://") ? typed : "https://\(typed)"),
      url.scheme?.lowercased() == "https", url.user() == nil, let host = url.host()?.lowercased(),
      host.contains("."), !host.hasSuffix(".")
    else { return nil }
    let port = url.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? ""
    return "https://\(host)\(port)"
  }

  /// As the Mac compares it: the address of a mail in small letters.
  static func handle(_ typed: String) -> String? {
    let plain = typed.trimmingCharacters(in: .whitespacesAndNewlines)
      .precomposedStringWithCanonicalMapping
    guard !plain.isEmpty, !plain.contains(where: \.isNewline) else { return nil }
    guard plain.contains("@") else { return plain }
    guard plain.wholeMatch(of: /[^\s,;:<>()\[\]"\\@]+@[^\s,;:<>()\[\]"\\@]+/) != nil else {
      return nil
    }
    return plain.lowercased()
  }

  /// The list of what the bot may do from now on, with this on it. Nil until everything is said.
  var draft: MandateDraft? {
    term.map { MandateDraft(bot: bot, space: space, everyday: true, add: [$0]) }
  }

  private var term: TermDraft? {
    switch whom {
    case .person:
      guard let account, let handle = Self.handle(person) else { return nil }
      // It is for new conversations too, so the first message to them is part of it. A number gets text messages.
      let covers: [Condition] = handle.contains("@") ? [.firstContact] : [.firstContact, .text]
      return TermDraft(
        tool: "draft_message", operation: "send",
        subject: .contact(ContactSubject(account: account, handle: handle)), covers: covers,
        coversTainted: tainted, coversDisclosure: disclosure)
    case .site:
      guard let origin = Self.origin(site) else { return nil }
      return TermDraft(
        tool: "web_fetch", operation: "fetch", subject: .site(SiteSubject(origin: origin)),
        coversTainted: tainted, coversDisclosure: disclosure)
    }
  }

  /// How far it reaches, in words.
  var reach: String? {
    switch whom {
    case .person:
      return Self.handle(person).map {
        "This covers every conversation with \($0), also new ones, and nobody else."
      }
    case .site:
      return Self.origin(site).map {
        "This covers every page of \($0.dropFirst("https://".count)), and no other site."
      }
    }
  }
}

/// A permission for a person as a whole or for a site. Only here is one given that no card asked for (R-106).
struct NewAllowancePage: View {
  let roster: RosterModel
  let stage: Stage
  @State private var wish: Allowance?
  @State private var accounts: [ConnectionView]?
  @State private var isBusy = false
  /// Drawn from this page, and not signed yet.
  @State private var drawn: VerifiedOffer?
  @Environment(\.leave) private var leave
  private let bot: Slug?

  init(bot: Slug?, roster: RosterModel, stage: Stage) {
    (self.bot, self.roster, self.stage) = (bot, roster, stage)
  }

  private var workspace: Workspace { roster.workspace }
  private var bots: [RosterModel.Entry] {
    (roster.pinned + roster.others + roster.hidden).filter { !$0.bot.spaces.isEmpty }
  }

  var body: some View {
    SidePage("Allow for good", id: "allow") {
      VStack(alignment: .leading, spacing: Space.xl) {
        HeroWords(
          title: Text("What may go without asking?"),
          line: Text("One bot, and one person or one site. You sign it, and one tap takes it back.")
        )
        .frame(maxWidth: .infinity)
        if let wish { form(wish) }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      Pill("Look at it", size: .large, id: "allow.sign") { ask() }
        .disabled(isBusy || wish?.draft == nil || !workspace.link.isLive)
    }
    .task(id: bots.map(\.id)) { begin() }
    .rereads(workspace, stage) { await read() }
  }

  /// With the bot whose page it came from, or the first.
  private func begin() {
    guard wish == nil, let entry = bot.flatMap(roster.entry) ?? bots.first,
      let space = entry.bot.spaces.first
    else { return }
    wish = Allowance(bot: entry.id, space: space)
  }

  private func read() async {
    if let answer = try? await workspace.connections() { accounts = answer.accounts }
    // Once it was signed it waits no longer.
    guard let drawn, let now: MandatesAnswer = try? await workspace.load("/mandates"),
      self.drawn?.id == drawn.id, !now.waiting.contains(where: { $0.pendingId == drawn.id })
    else { return }
    self.drawn = nil
    leave()
  }

  // MARK: The sentence

  /// Accounts of this space through which something can be written to somebody.
  private func senders(_ wish: Allowance) -> [ConnectionView] {
    (accounts ?? []).filter { $0.space == wish.space && !$0.can.asks.isEmpty }
  }

  @ViewBuilder private func form(_ wish: Allowance) -> some View {
    let entry = roster.entry(wish.bot)
    Sentence {
      InlinePill(entry?.face.name ?? wish.bot, bot: entry?.face, id: "allow.bot") {
        ForEach(bots) { other in
          Button(other.face.name) {
            set {
              $0.bot = other.id
              if !other.bot.spaces.contains($0.space) { $0.space = other.bot.spaces[0] }
              $0.account = nil
            }
          }
        }
      }
      Text("may, for")
      InlinePill(Words.space(wish.space), id: "allow.space") {
        ForEach(entry?.bot.spaces ?? [], id: \.self) { space in
          Button(Words.space(space)) {
            set { ($0.space, $0.account) = (space, nil) }
          }
        }
      }
      InlinePill(wish.whom == .person ? "write to" : "open", id: "allow.whom") {
        Button(wish.whom == .person ? "open a site" : "write to a person") {
          set { $0.whom = $0.whom == .person ? .site : .person }
        }
      }
      Text(wish.whom == .person ? "one person" : "one site")
    }
    .font(Letters.lead).foregroundStyle(Tint.ink)
    switch wish.whom {
    case .person: person(wish)
    case .site:
      field(
        "example.com", text: Binding(get: { wish.site }, set: { new in set { $0.site = new } }),
        words: "The address of the site", id: "allow.site")
    }
    if let reach = wish.reach {
      Text(MarkedText.attributed(reach)).exactly().font(Letters.message)
        .foregroundStyle(Tint.ink).accessibilityIdentifier("allow.reach")
      covers(wish)
    }
    if !workspace.link.isLive {
      Text("This needs a connection to your Mac.").font(Letters.small).foregroundStyle(Tint.text2)
    }
  }

  @ViewBuilder private func person(_ wish: Allowance) -> some View {
    let senders = senders(wish)
    VStack(alignment: .leading, spacing: Space.s) {
      field(
        "name@example.com",
        text: Binding(get: { wish.person }, set: { new in set { $0.person = new } }),
        words: "Their address, or their number", id: "allow.person")
      if senders.isEmpty {
        Text(
          accounts == nil
            ? "Your accounts are on their way."
            : "No account of this space can write to anybody. Connect one first."
        )
        .font(Letters.small).foregroundStyle(Tint.text2).accessibilityIdentifier("allow.no_account")
      } else {
        Sentence {
          Text("from")
          InlinePill(
            senders.first { $0.id == wish.account }.map(Self.name) ?? "which account?",
            id: "allow.account"
          ) {
            ForEach(senders, id: \.id) { account in
              Button(Self.name(account)) { set { $0.account = account.id } }
            }
          }
        }
        .font(Letters.message).foregroundStyle(Tint.ink)
      }
      if !roster.access.reaches {
        Text("No bot can send mail or messages by itself yet. This counts once it can.")
          .font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
  }

  private static func name(_ account: ConnectionView) -> String {
    account.address.map { "\(account.label), \($0)" } ?? account.label
  }

  private func field(
    _ example: String, text: Binding<String>, words: LocalizedStringKey, id: String
  ) -> some View {
    TextField(example, text: text).plainEntry().font(Letters.message).entryLook()
      .accessibilityLabel(words).accessibilityIdentifier(id)
  }

  /// Each asks for more than the plain permission, so each is a choice of its own.
  private func covers(_ wish: Allowance) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Toggle(
        GrantWords.sentence(.tainted),
        isOn: Binding(get: { wish.tainted }, set: { new in set { $0.tainted = new } })
      )
      .accessibilityIdentifier("allow.tainted")
      Toggle(
        GrantWords.sentence(.disclosure),
        isOn: Binding(get: { wish.disclosure }, set: { new in set { $0.disclosure = new } })
      )
      .accessibilityIdentifier("allow.disclosure")
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
  }

  private func set(_ change: (inout Allowance) -> Void) {
    guard var new = wish else { return }
    change(&new)
    wish = new
  }

  private func ask() {
    guard var draft = wish?.draft, !isBusy else { return }
    // Another look at the same list changes the one that waits.
    if let drawn, drawn.sheet.bot == draft.bot, drawn.sheet.space == draft.space {
      draft.pendingId = drawn.id
    }
    isBusy = true
    Task { [draft] in
      do {
        let sheet = try await workspace.draw(draft)
        drawn = sheet
        await stage.perform(.sign(.mandate([sheet])), card: nil)
      } catch { stage.problem = Words.problem(error) }
      isBusy = false
    }
  }
}
