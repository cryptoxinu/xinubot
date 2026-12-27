import Look
import SwiftUI
import XinuCards

/// What the owner keeps for his bots to use. Lane L81 fills it from the vault of the host; no secret is ever in it.
public struct VaultShelf: Sendable, Equatable {
  public enum Rule: Int, Sendable, CaseIterable { case always, ask, never }

  public struct Item: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let line: String
    public let face: VaultFace.Kind
    public var rule: Rule
    /// Only a card has these two.
    public let ending: String?
    public let until: String?

    public init(
      _ id: String, _ name: String, line: String, face: VaultFace.Kind, rule: Rule,
      ending: String? = nil, until: String? = nil
    ) {
      self.id = id
      self.name = name
      self.line = line
      self.face = face
      self.rule = rule
      self.ending = ending
      self.until = until
    }
  }

  public struct Group: Sendable, Equatable, Identifiable {
    public let title: String
    public var items: [Item]
    public var id: String { title }

    public init(_ title: String, _ items: [Item]) {
      self.title = title
      self.items = items
    }
  }

  /// One time that a bot used an item.
  public struct Use: Sendable, Equatable {
    public let what: String
    public let how: String
    public let sum: String

    public init(_ what: String, _ how: String, _ sum: String) {
      self.what = what
      self.how = how
      self.sum = sum
    }
  }

  public var groups: [Group]
  public let uses: [String: [Use]]
  /// "61.20 of 300 EUR", by item.
  public let sums: [String: String]
  public let bots: [BotFace]

  public init(groups: [Group], uses: [String: [Use]], sums: [String: String], bots: [BotFace]) {
    self.groups = groups
    self.uses = uses
    self.sums = sums
    self.bots = bots
  }
}

/// The vault in the window of the Mac: the list, and beside it the picked item.
public struct VaultWindow: View {
  @State private var shelf: VaultShelf
  @State private var picked: String?
  private let act: ((Act) -> Void)?
  @State private var search = ""
  @FocusState private var isTyping: Bool
  @Environment(Desk.self) private var desk

  /// What the host does for the owner. Without a listener these buttons are off.
  public enum Act: Sendable, Equatable {
    case add
    /// The vault itself shows it, after Touch ID.
    case show(item: String)
    case remove(item: String)
  }

  public init(_ shelf: VaultShelf, picked: String? = nil, act: ((Act) -> Void)? = nil) {
    self.act = act
    _shelf = State(initialValue: shelf)
    _picked = State(initialValue: picked ?? shelf.groups.first?.items.first?.id)
  }

  public var body: some View {
    ListAndItem(desk: desk) {
      HeaderBar {
      } middle: {
        TitlePill("Vault")
      } trailing: {
        RoundButton("Add to the vault", "plus", id: "vault.add") { act?(.add) }.disabled(act == nil)
      }
      SideSearch(text: $search, isTyping: $isTyping, id: "vault.search")
        .padding(.horizontal, Space.page).padding(.top, Space.card)
    } rows: {
      ForEach(found) { group in
        GroupLabel(
          LocalizedStringKey(group.title),
          note: group.id == found.first?.id ? String(localized: "Bots may use") : nil)
        ForEach(group.items) { row($0) }
      }
    } item: {
      if let item {
        VaultWindowItem(shelf: shelf, item: item, change: change, act: act).id(item.id)
      }
    }
    .accessibilityIdentifier("vault")
  }

  private var found: [VaultShelf.Group] {
    let words = search.trimmingCharacters(in: .whitespaces)
    guard !words.isEmpty else { return shelf.groups }
    return shelf.groups.compactMap { group in
      let items = group.items.filter {
        $0.name.localizedStandardContains(words) || $0.line.localizedStandardContains(words)
      }
      return items.isEmpty ? nil : VaultShelf.Group(group.title, items)
    }
  }

  private var item: VaultShelf.Item? {
    shelf.groups.flatMap(\.items).first { $0.id == picked }
  }

  private func row(_ item: VaultShelf.Item) -> some View {
    PickRow(
      Text(verbatim: item.name), line: Text(verbatim: item.line), isPicked: item.id == picked,
      id: "vault.\(item.id)"
    ) {
      picked = item.id
      desk.openItem()
    } picture: {
      VaultFace(item.face, .small)
    } end: {
      Text(item.rule.words).font(item.rule == .always ? Letters.second.medium : Letters.second)
        .foregroundStyle(item.rule == .always ? Tint.ink : Tint.text2)
    }
  }

  private func change(_ rule: VaultShelf.Rule) {
    for group in shelf.groups.indices {
      for index in shelf.groups[group].items.indices
      where shelf.groups[group].items[index].id == picked {
        shelf.groups[group].items[index].rule = rule
      }
    }
  }
}

extension VaultShelf.Rule {
  var words: LocalizedStringKey {
    switch self {
    case .always: "Always"
    case .ask: "Ask me"
    case .never: "Never"
    }
  }
}

/// One item: its face, what bots may do with it as a sentence, and where it was used.
struct VaultWindowItem: View {
  let shelf: VaultShelf
  let item: VaultShelf.Item
  let change: (VaultShelf.Rule) -> Void
  let act: ((VaultWindow.Act) -> Void)?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        head
        sentence.padding(.top, Space.page)
        ThreePills(
          VaultShelf.Rule.allCases.map(\.words), picked: item.rule.rawValue, id: "vault.rule"
        ) { change(VaultShelf.Rule(rawValue: $0) ?? .ask) }
        .frame(maxWidth: Size.Mac.threePills).padding(.top, Space.m)
        if let uses = shelf.uses[item.id], !uses.isEmpty { used(uses) }
      }
      .itemPage()
    }
    .scrollBounceBehavior(.basedOnSize)
  }

  /// The face of a card stands beside its words, and above them when they would have no room.
  @ViewBuilder private var head: some View {
    if let ending = item.ending {
      let face = CardFace(
        name: item.name, ending: ending, until: item.until ?? "", isSmall: true)
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .top, spacing: Corner.macSheet) {
          face
          title.frame(
            minWidth: Size.Mac.besideCard, idealWidth: Size.Mac.besideCard, maxWidth: .infinity)
        }
        VStack(alignment: .leading, spacing: Space.xl) {
          face
          title
        }
      }
    } else {
      title
    }
  }

  private var title: some View {
    VStack(alignment: .leading, spacing: Corner.card) {
      HStack {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: item.name).font(Letters.item).tracking(Tracking.title)
            .accessibilityAddTraits(.isHeader)
          Text(verbatim: item.line)
            .font(Letters.row.weight(.regular)).foregroundStyle(Tint.text2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        MoreMenu(id: "vault.more") {
          Button("Remove", systemImage: "trash", role: .destructive) {
            act?(.remove(item: item.id))
          }
        }
        .disabled(act == nil)
      }
      if let ending = item.ending {
        HStack {
          Text(verbatim: "•••• •••• •••• \(ending)").font(Letters.row.weight(.regular))
            .monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel("Number ending in \(ending)")
          WordButton("Show", .ink, id: "vault.show") { act?(.show(item: item.id)) }
            .disabled(act == nil)
        }
        .itemField()
      }
    }
    .foregroundStyle(Tint.ink)
  }

  /// "Mara can pay up to 15 EUR at shop.example without asking."
  private var sentence: some View {
    Sentence(gap: Space.xs, line: Size.Mac.sentence) {
      ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
        switch part {
        case .words(let words):
          // Each word on its own, so that a line can break between any two.
          ForEach(words.split(separator: " "), id: \.self) {
            Text(verbatim: String($0)).font(Letters.sentence)
          }
        case .end(let words): Text(verbatim: words).font(Letters.sentence)
        case .choice(let title, let bot):
          InlinePill(title, bot: bot, id: "vault.part") { Button(title) {} }
        }
      }
    }
    .foregroundStyle(Tint.ink)
    .accessibilityElement(children: .contain)
  }

  private enum Part {
    case words(String)
    /// Never broken at the end of a line.
    case end(String)
    case choice(String, BotFace?)
  }

  private var parts: [Part] {
    let who = shelf.bots.first.map { Part.choice($0.name, $0) } ?? .words("Your bots")
    let end =
      switch item.rule {
      case .always: "without asking."
      case .ask: "once you said yes."
      case .never: ""
      }
    let can = item.rule == .never ? "can never" : "can"
    guard item.ending != nil else { return [who, .words("\(can) use it \(end)")] }
    if item.rule == .never { return [who, .words("can never pay with it.")] }
    return [
      who, .words("\(can) pay up to"), .choice("15 EUR", nil), .words("at"),
      .choice("shop.example", nil), .end(end),
    ]
  }

  private func used(_ uses: [VaultShelf.Use]) -> some View {
    VStack(spacing: 0) {
      Hairline().padding(.top, Space.composer).padding(.bottom, Space.l)
      HStack(alignment: .firstTextBaseline) {
        Text("This month").font(Letters.row.semibold)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let sum = shelf.sums[item.id] {
          Text(verbatim: sum).font(Letters.row.weight(.regular)).foregroundStyle(Tint.text2)
        }
      }
      .padding(.bottom, Space.ten)
      ForEach(Array(uses.enumerated()), id: \.offset) { index, use in
        Hairline()
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: use.what).frame(maxWidth: .infinity, alignment: .leading)
          Text(verbatim: use.how)
          Text(verbatim: use.sum).frame(width: Size.Mac.sum, alignment: .trailing)
        }
        .font(index == uses.count - 1 ? Letters.row.semibold : Letters.row.weight(.regular))
        .padding(.vertical, Corner.tileSmall)
        .accessibilityElement(children: .combine)
      }
    }
    .foregroundStyle(Tint.ink).monospacedDigit()
  }
}
