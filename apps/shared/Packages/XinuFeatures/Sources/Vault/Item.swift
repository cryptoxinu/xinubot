import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// How long a value stays on the screen. The owner sets it on the page of this device.
enum ShowTime {
  static let key = "vault.show.seconds"

  /// What is kept there can be anything, and only the times that are offered count.
  static func seconds(_ stored: Int) -> Int {
    VaultDesk.times.contains(stored) ? stored : VaultDesk.usualTime
  }
  /// A file has to come first and be read, so an item with one stays for the longest time.
  static func seconds(_ stored: Int, for item: VaultItem) -> Int {
    item.fields.contains { $0.name == VaultFile.field }
      ? max(seconds(stored), VaultDesk.times.max() ?? 0) : seconds(stored)
  }
}

/// Why an item cannot be shown now, in one line.
struct InTheWay: Equatable {
  let words: String
  /// Whether asking would be for nothing. Without a connection the owner may still try.
  let stops: Bool

  init?(_ item: VaultItem, _ content: VaultContent, isLive: Bool, setsUp: Bool) {
    if !content.isSetUp, content.isRead, !setsUp {
      (words, stops) = (Words.problem(VaultProblem.notYet), true)
    } else if content.isSetUp, !content.opens {
      let problem: VaultProblem = content.isClosed ? .closed : .cannotOpen
      (words, stops) = (Words.problem(problem), true)
    } else if content.isSetUp, item.isProvisional {
      // Before the set-up every item is, and the first one that is shown sets the vault up.
      (words, stops) = ("Your Mac is still locking this. It takes a moment.", true)
    } else if !isLive, !content.kept.contains(item.id) {
      (words, stops) = ("Showing this needs a connection to your Mac.", false)
    } else {
      return nil
    }
  }
}

/// The page of one item, from its chip in a talk. There the owner can have it shown.
enum VaultItemSurface: Surface {
  /// `VaultItemSheet` is another one: a notice opens that, over the talk.
  static let id = "vault.item_page"
  static let opensAsPage = true

  static func open(_ item: ItemId) -> ActionEffect { .open(surface: id, ["id": item]) }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let workspace = context.stage.host as? Workspace, let item = parameters["id"] {
        ItemFromTalk(id: item, workspace: workspace)
      }
    }
  }
}

private struct ItemFromTalk: View {
  let id: ItemId
  let workspace: Workspace
  @Environment(\.botFaces) private var bots
  @Environment(\.leave) private var leave

  var body: some View {
    VaultItemPage(id: id, workspace: workspace, bots: bots) { leave() }
      .task { workspace.secrets.refresh() }
  }
}

/// One thing in the vault: what it is, what bots may do with it, and what they did.
struct VaultItemPage: View {
  let id: ItemId
  let workspace: Workspace
  let bots: [BotFace]
  let leave: () -> Void
  @State private var chooser: Chooser
  @State private var log: [VaultUse] = []
  @State private var isOpening = false
  @State private var problem: String?
  @State private var asksRemoval = false
  @AppStorage(ShowTime.key) private var seconds = VaultDesk.usualTime

  private var desk: VaultDesk { workspace.secrets }

  init(id: ItemId, workspace: Workspace, bots: [BotFace], leave: @escaping () -> Void) {
    self.id = id
    self.workspace = workspace
    self.bots = bots
    self.leave = leave
    _chooser = State(
      initialValue: Chooser(id, desk: workspace.secrets, bots: bots.map(\.slug)) { slug in
        bots.first { $0.slug == slug }?.name ?? slug
      })
  }

  var body: some View {
    ScrollView {
      if let item = desk.item(id) {
        VaultItemView(
          item: item, log: log, bots: bots, chooser: chooser, now: workspace.now(),
          canShow: !isOpening && inTheWay(item)?.stops != true,
          note: problem ?? inTheWay(item)?.words ?? VaultWords.leftOut(desk.leftOut[id], item.kind)
            ?? Expiry.line(item, now: workspace.now())
        ) { show(item) }
        .padding(.bottom, Space.xxl)
      } else if desk.content.isRead {
        HeroWords(
          title: Text("This is no longer in the vault"),
          line: Text("It was removed here or on another device.")
        )
        .padding(.horizontal, Space.xl).padding(.top, Size.emptyLift / 2)
      }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if Compat.isPhone { RoundButton("Back", "chevron.left", id: "header.back", action: leave) }
      } trailing: {
        if let item = desk.item(id) { menu(item) }
      }
      .padding(.bottom, Space.tight)
    }
    .background(Compat.isPhone ? Tint.canvas : Tint.side)
    .accessibilityElement(children: .contain).accessibilityIdentifier("vault.page")
    .task(id: desk.content.changes) {
      if let found = try? await desk.log(of: id) {
        log = found
        chooser.used(found)
      }
    }
    .onChange(of: desk.item(id)?.version) { chooser.back() }
    .confirmationDialog(
      Text(verbatim: "Remove \(desk.item(id)?.title ?? "this")?"), isPresented: $asksRemoval,
      titleVisibility: .visible
    ) {
      Button("Remove", role: .destructive, action: remove)
    } message: {
      Text(
        "It is deleted here and on your Mac. Older backups hold it until newer ones have taken their place, which takes a week at least."
      )
    }
  }

  private func inTheWay(_ item: VaultItem) -> InTheWay? {
    InTheWay(item, desk.content, isLive: workspace.link.isLive, setsUp: workspace.setsUpVault)
  }

  private func menu(_ item: VaultItem) -> some View {
    Menu {
      let isKept = desk.content.kept.contains(item.id)
      Toggle(
        isOn: Binding(get: { isKept }) { on in
          act { if on { try await desk.keep(id) } else { try await desk.dropKept(id) } }
        }
      ) {
        Text("Available offline")
        Text(isKept ? "It opens without a connection." : "Off: needs a connection to open.")
      }
      .disabled(!isKept && !workspace.link.isLive)
      Divider()
      Button("Remove", systemImage: "trash", role: .destructive) { asksRemoval = true }
        .disabled(!workspace.link.isLive)
    } label: {
      RoundLabel("More", "ellipsis")
    }
    .buttonStyle(.plain).accessibilityIdentifier("vault.menu")
  }

  private func show(_ item: VaultItem) {
    guard !isOpening else { return }
    isOpening = true
    act {
      defer { isOpening = false }
      do {
        try await desk.show(item, for: ShowTime.seconds(seconds, for: item))
      } catch WorkspaceError
        .notSigned
      {}
    }
  }

  private func remove() {
    act {
      try await desk.remove(id)
      leave()
    }
  }

  private func act(_ work: @escaping () async throws -> Void) {
    problem = nil
    Task { do { try await work() } catch { problem = Words.problem(error) } }
  }
}

/// The page of an item without its bar.
struct VaultItemView: View {
  let item: VaultItem
  let log: [VaultUse]
  let bots: [BotFace]
  let chooser: Chooser
  let now: Date
  var canShow = true
  var note: String?
  let show: () -> Void
  @State private var isAddingPlace = false
  @State private var place = ""
  @FocusState private var isTyping: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      head
      if let note {
        Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.text2)
          .padding(.top, Space.s).accessibilityIdentifier("vault.note")
      }
      if !shownFields.isEmpty { facts.padding(.top, Space.l) }
      choice.padding(.top, Space.xl)
      use.padding(.top, Space.xl)
    }
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page).padding(.top, Space.m)
    .frame(maxWidth: Size.column)
  }

  // MARK: What it is

  @ViewBuilder private var head: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if item.kind == .card {
        CardFace(
          name: item.title, ending: item.hint.ending ?? "", until: value("expiry") ?? ""
        )
        .frame(maxWidth: .infinity)
      } else {
        VaultFace(VaultWords.face(item), .page).frame(maxWidth: .infinity)
      }
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .center, spacing: Space.m) {
          title.lineLimit(1).fixedSize()
          Spacer(minLength: 0)
          open
        }
        VStack(alignment: .leading, spacing: Space.m) {
          title
          open
        }
      }
    }
  }

  private var title: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(verbatim: item.title).exactly().titleLetters().accessibilityAddTraits(.isHeader)
      if let line = VaultWords.line(item) {
        unbroken(Text(verbatim: line).exactly()).font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
  }

  @ViewBuilder private var open: some View {
    if item.fields.contains(where: \.secret) {
      Pill("Show", symbol: Compat.isPhone ? "faceid" : "touchid", id: "vault.show", action: show)
        .disabled(!canShow)
    }
  }

  /// An address is never cut or broken: what is too long goes sideways (rule 23a). A field below wraps, so that all of it
  /// is seen at once.
  private func unbroken(_ text: Text) -> some View {
    // What scrolls has no baseline. The hidden text gives the row its size and its line.
    text.lineLimit(1).textSelection(.disabled).hidden().overlay(alignment: .leading) {
      ScrollView(.horizontal) { text.lineLimit(1).fixedSize() }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }
  }

  private func value(_ name: String) -> String? { item.fields.first { $0.name == name }?.value }

  /// The date of a card stands on its face and under its name.
  private var shownFields: [VaultFieldShown] {
    item.fields.filter { item.kind != .card || $0.name != "expiry" }
  }

  private var facts: some View {
    Facts {
      ForEach(shownFields, id: \.name) { field in
        let name = VaultWords.field(field.name)
        FactRow(Text(verbatim: name)) {
          if field.secret {
            Text(verbatim: Self.dots)
          } else {
            Text(verbatim: field.value ?? "").exactly().textSelection(.enabled)
          }
        }
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isStaticText)
        .accessibilityLabel(name).accessibilityValue(field.secret ? "hidden" : field.value ?? "")
        .accessibilityIdentifier("vault.field.\(field.name)")
      }
    }
  }

  static let dots = "••••••••"

  // MARK: What bots may do

  private var choice: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Hairline()
      ChoiceControl(
        id: "vault.choice", picked: chooser.shown.choice, asks: chooser.asks, risk: chooser.risk,
        canAllow: chooser.canAllow, isBusy: chooser.isBusy, pick: chooser.pick,
        allow: chooser.allow,
        back: {
          isAddingPlace = false
          chooser.back()
        }, signs: chooser.signs
      ) {
        TappedSentence(parts: chooser.parts) { pill($0) }
        if item.kind == .card, chooser.shown.choice == .always {
          Text(verbatim: VaultWords.repeating).font(Letters.small).foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("vault.limit.repeating")
        }
        if isAddingPlace, chooser.shown.choice == .always { entry }
      }
      if chooser.isClosing, !chooser.asks {
        Text(verbatim: VaultWords.closing).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("vault.closing")
      }
      if let problem = chooser.problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("vault.choice.problem")
      }
    }
  }

  @ViewBuilder private func pill(_ part: VaultWords.Part) -> some View {
    switch part {
    case .words: EmptyView()
    case .bots(let title):
      let wish = chooser.shown
      let one = wish.everyBot ? nil : bots.first { $0.slug == wish.bots.first }
      InlinePill(title, bot: one, id: "vault.bots") {
        Toggle(
          "Every bot",
          isOn: Binding {
            wish.everyBot
          } set: { _ in
            chooser.tickEvery()
          })
        Divider()
        ForEach(bots, id: \.slug) { bot in
          Toggle(
            bot.name,
            isOn: Binding {
              !wish.everyBot && wish.bots.contains(bot.slug)
            } set: { _ in
              chooser.tick(bot.slug)
            })
        }
      }
    case .limit(let title):
      InlinePill(title, id: "vault.limit") {
        limits("One purchase", \.perPurchase, [50, 100, 200, 500])
        limits("A month", \.perMonth, [200, 500, 1000, 2000])
        shops
      }
    case .place(let title):
      let places = chooser.shown.places
      InlinePill(title, id: "vault.place") {
        ForEach(places.indices, id: \.self) { index in
          Button("Remove \(VaultWords.name(places[index]))", systemImage: "minus.circle") {
            chooser.remove(place: index)
          }
        }
        Button("Add a place", systemImage: "plus") {
          isAddingPlace = true
          isTyping = true
        }
      }
    }
  }

  private func limits(
    _ title: LocalizedStringKey, _ part: WritableKeyPath<CardLimit, Int?>, _ offers: [Int]
  ) -> some View {
    let limit = chooser.shown.limit ?? CardLimit(currency: VaultWords.firstLimit().currency)
    let unit = VaultWords.unit(limit.currency)
    let own = limit[keyPath: part].map { [$0] } ?? []
    let all = Set(offers.map { $0 * unit } + own).sorted()
    return Picker(
      title,
      selection: Binding {
        limit[keyPath: part]
      } set: { amount in
        var next = chooser.shown
        var limit = limit
        limit[keyPath: part] = amount
        next.limit = limit
        chooser.change(next)
      }
    ) {
      ForEach(all, id: \.self) { amount in
        Text(verbatim: VaultWords.money(amount, limit.currency)).tag(Int?.some(amount))
      }
      Text("Any amount").tag(Int?.none)
    }
  }

  /// The third limit of a card: the shops where it holds at all (R-323).
  private var shops: some View {
    let picked = chooser.shown.limit?.shops
    return Menu("Shops") {
      Toggle(
        "Any shop it can be used at",
        isOn: Binding {
          picked == nil
        } set: { _ in
          chooser.anyShop()
        }
      )
      Divider()
      ForEach(chooser.shops, id: \.self) { shop in
        Toggle(
          isOn: Binding {
            picked?.contains(shop) == true
          } set: { _ in
            chooser.tick(shop: shop)
          }
        ) { Text(verbatim: VaultWords.name(.site(SitePlace(origin: shop)))) }
      }
    }
  }

  private var entry: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      HStack(spacing: Space.s) {
        TextField("shop.example", text: $place).entryLook().focused($isTyping)
          .plainEntry().onSubmit(addPlace)
          .accessibilityLabel("A site where bots may use it").accessibilityIdentifier(
            "vault.place.text")
        Pill("Add", id: "vault.place.add", action: addPlace)
          .disabled(VaultWords.origin(place) == nil)
      }
      SiteNote(typed: place)
    }
  }

  private func addPlace() {
    guard let origin = VaultWords.origin(place) else { return }
    (place, isAddingPlace) = ("", false)
    chooser.add(site: origin)
  }

  // MARK: What bots did

  @ViewBuilder private var use: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if item.kind == .card, !log.isEmpty {
        let sums = VaultWords.thisMonth(log, now: now)
        let sum = Text(
          verbatim: sums.isEmpty ? VaultWords.money(0, currency) : sums.joined(separator: ", ")
        ).monospacedDigit()
        ViewThatFits(in: .horizontal) {
          HStack(spacing: Space.m) {
            Text("This month").fixedSize()
            Spacer(minLength: 0)
            sum.fixedSize()
          }
          VStack(alignment: .leading, spacing: Space.hair) {
            Text("This month")
            sum
          }
        }
        .font(Letters.second.medium).accessibilityElement(children: .combine)
        rows(VaultWords.month(log, now: now))
      } else {
        rows(Array(log.prefix(Self.shownUses)))
      }
      Text(verbatim: VaultWords.use(item, now: now)).font(Letters.small)
        .foregroundStyle(Tint.text2).accessibilityIdentifier("vault.use")
    }
  }

  private var currency: String { item.limit?.currency ?? VaultWords.firstLimit().currency }
  private static let shownUses = 20

  private func rows(_ uses: [VaultUse]) -> some View {
    Facts {
      ForEach(Array(uses.enumerated()), id: \.offset) { _, use in
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          VStack(alignment: .leading, spacing: Space.hair) {
            Text(verbatim: use.place).exactly().font(Letters.second.medium).lineLimit(2)
            Text(
              verbatim:
                "\(bots.first { $0.slug == use.bot }?.name ?? use.bot), \(VaultWords.when(use.at, now: now))"
            )
            .font(Letters.small).foregroundStyle(Tint.text2)
          }
          Spacer(minLength: 0)
          Text(verbatim: VaultWords.end(use)).font(Letters.second).monospacedDigit()
            .foregroundStyle(use.end == .done ? Tint.ink : Tint.text2)
        }
        .padding(.vertical, Space.ten)
        .accessibilityElement(children: .combine)
      }
    }
  }
}
