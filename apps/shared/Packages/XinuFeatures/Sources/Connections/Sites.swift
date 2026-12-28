import Foundation
import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// An account at a site: the owner gives its address, and signs in on the next sheet. Nothing secret is typed here.
struct AddSite: View {
  let flow: ConnectionFlow
  @State private var address = ""
  @State private var name = ""

  /// The service of the list that opens this page.
  static let service = "site.address"

  var body: some View {
    AskSheet {
      VaultFace(service: Self.site(address)?.host ?? "A site")
      HeroWords(
        title: Text("Which site?"),
        line: Text("You sign in next. Your bots use it only when you let them."))
      VStack(spacing: Space.ten) {
        TextField(text: $address, prompt: hint("shop.example")) { Text("Address of the site") }
          .plainEntry().entryLook().onSubmit { Task { await add(to: flow.spaces[0]) } }
          .accessibilityLabel("Address of the site").accessibilityIdentifier("site.address")
        TextField(text: $name, prompt: hint("Name, if you like")) { Text("Name, if you like") }
          .entryLook().accessibilityLabel("Name, if you like").accessibilityIdentifier("site.name")
      }
      if let missing = flow.missing {
        Say(missing, font: Letters.second, colour: Tint.danger)
          .accessibilityIdentifier("site.missing")
      }
    } buttons: {
      ForEach(flow.spaces, id: \.self) { space in
        BigPill(
          ConnectionWords.connect(to: space), space == flow.spaces.first ? .main : .pale,
          id: "site.\(space)"
        ) { await add(to: space) }
        .disabled(address.isEmpty)
      }
      WordButton("Cancel", id: "connection.not_now") { flow.close() }
    }
    .onEscape { flow.close() }
    .onAppear {
      // Another account of the same site, whose row has its name as long as the owner gave it no other.
      guard address.isEmpty, let row = flow.row, row.isSite else { return }
      address = Self.site(flow.name)?.shown ?? ""
    }
  }

  private func hint(_ words: LocalizedStringKey) -> Text {
    Text(words).foregroundStyle(Tint.text2)
  }

  private func add(to space: Slug) async {
    guard let site = Self.site(address) else { return flow.miss(SiteWords.noAddress) }
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    await flow.add(
      .object(["address": .string("https://\(site.shown)")]), named: name.isEmpty ? nil : name,
      to: space, of: Self.service)
  }

  /// What the owner typed or pasted, with the https that they left out. Only its site counts.
  static func site(_ words: String) -> SiteAddress? {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.contains(where: \.isWhitespace),
      let site = SiteAddress(words.contains("://") ? words : "https://\(words)"),
      site.host.contains("."), !site.host.hasSuffix(".")
    else { return nil }
    return site
  }
}

/// Which bots may use this account.
struct SiteBotsPage: View {
  let flow: ConnectionFlow
  @State private var picked: Set<Slug>
  @State private var bots: [Slug: String]

  /// `bots`: those that are known already.
  init(flow: ConnectionFlow, bots: [Slug: String] = [:]) {
    self.flow = flow
    _bots = State(initialValue: bots)
    _picked = State(initialValue: Set(flow.row?.bots ?? []))
  }

  var body: some View {
    let before = Set(flow.row?.bots ?? [])
    AskSheet {
      VaultFace(service: flow.name)
      HeroWords(
        title: Text("Who may use it?"), line: flow.row.map { Text(address: $0.label) })
      VStack(spacing: 0) {
        ForEach(all, id: \.slug) { bot in
          AnswerRow(
            Text(verbatim: bot.name).exactly(), isPicked: picked.contains(bot.slug),
            prominentCheck: true, id: "site.bot.\(bot.slug)"
          ) { if picked.remove(bot.slug) == nil { picked.insert(bot.slug) } }
        }
      }
      if picked.isEmpty { Say("No bot may use it then.", font: Letters.second) }
    } buttons: {
      BigPill("Save", id: "site.bots.save") {
        await flow.allow(bots: all.map(\.slug).filter(picked.contains))
      }
      .disabled(picked == before || !flow.model.host.link.isLive)
      WordButton("Back", id: "site.bots.back") { flow.show(.detail) }
    }
    .task { bots = await flow.model.host.botNames(in: flow.row?.space ?? "personal") }
  }

  private var all: [(slug: Slug, name: String)] {
    bots.map { (slug: $0.key, name: $0.value) }.sorted { ($0.name, $0.slug) < ($1.name, $1.slug) }
  }
}

/// The Mac opens the page. The sheet that signs in there follows by itself.
struct SiteOpeningPage: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      Avatar(.app, state: .working, size: Size.Avatar.sheet)
      HeroWords(title: Text(address: flow.name), line: nil)
      Say(SiteWords.opening)
    } buttons: {
      WordButton("Cancel", id: "connection.not_now") { flow.close() }
    }
    .onEscape { flow.close() }
  }
}
