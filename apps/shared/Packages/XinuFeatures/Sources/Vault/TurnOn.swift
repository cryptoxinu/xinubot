import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// After a restore or a new value, the owner can keep asking for one item or renew “Always” for the checked ones.
public enum VaultTurnOn: Surface {
  public static let id = "vault.turn_on"
  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    TurnOnSheet()
  }
}

private struct TurnOnSheet: View {
  /// The ones that need a look of their own.
  @State private var left: Set<ItemId> = []
  @State private var unticked: Set<ItemId> = []
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.botFaces) private var bots
  @Environment(\.dismiss) private var dismiss

  private var items: [VaultItem] {
    guard let desk else { return [] }
    return desk.content.wereAlways.compactMap(desk.item)
  }
  private var why: VaultCall.Why {
    VaultCall.Why(items.map(\.id), renewed: desk?.content.renewed ?? [])
  }
  private var review: TurnOnView {
    TurnOnView(
      items: items, left: left, unticked: unticked, why: why, problem: problem,
      name: { slug in bots.first { $0.slug == slug }?.name ?? slug }, keepAsking: keepAsking
    ) { item in unticked.formSymmetricDifference([item]) }
  }

  var body: some View {
    FittedSheet(id: VaultTurnOn.id) {
      review.disabled(isBusy || desk?.content.opens != true)
    } foot: { _ in
      if desk?.content.opens == true, !items.isEmpty {
        review.confirmation(turnOn).disabled(isBusy).padding(.top, Space.page)
      }
    }
    .onChange(of: items.isEmpty) { _, empty in
      if empty { dismiss() }
    }
  }

  private func turnOn(_ reviewed: [VaultItem]) {
    guard let all = TurnOnView.submission(reviewed: reviewed, current: review.picked) else {
      return
    }
    decide { desk in
      let changed = try await desk.turnOn(
        all, reason: "Let bots use \(TurnOnView.counted(all.count)) without asking again.")
      left.formUnion(changed)
    }
  }

  private func keepAsking(_ item: VaultItem) {
    decide { desk in
      try await desk.keepAsking(item)
      // Until the list catches up, leave this item out of the selection.
      unticked.insert(item.id)
    }
  }

  private func decide(_ act: @escaping @MainActor (VaultDesk) async throws -> Void) {
    guard let desk, desk.content.opens, !isBusy else { return }
    (isBusy, problem) = (true, nil)
    Task {
      defer { isBusy = false }
      do { try await act(desk) } catch WorkspaceError.notSigned {} catch {
        problem = Words.problem(error)
      }
    }
  }
}

struct TurnOnView: View {
  let items: [VaultItem]
  let left: Set<ItemId>
  let unticked: Set<ItemId>
  var why = VaultCall.Why.restore
  var problem: String?
  let name: (Slug) -> String
  let keepAsking: (VaultItem) -> Void
  let tick: (ItemId) -> Void
  @Environment(\.dynamicTypeSize) private var letters

  static func counted(_ count: Int) -> String { count == 1 ? "1 item" : "\(count) items" }

  var picked: [VaultItem] {
    items.filter {
      $0.lastSigned != nil && !unticked.contains($0.id) && !left.contains($0.id)
    }
  }

  static func submission(reviewed: [VaultItem], current: [VaultItem]) -> [VaultItem]? {
    guard !reviewed.isEmpty, !current.isEmpty else { return nil }
    return current
  }

  func confirmation(_ turnOn: @escaping ([VaultItem]) -> Void) -> some View {
    let reviewed = picked
    let count = reviewed.count
    return Pill(size: .large, id: "turn_on.allow", action: { turnOn(reviewed) }) {
      PillWords(
        title: Text(verbatim: "Turn on “Always” for \(Self.counted(count))"),
        symbol: Compat.isPhone ? "faceid" : "touchid")
    }
    .disabled(count == 0)
  }

  /// All that is signed again: each bot and each place by name (VK-7).
  static func line(_ item: VaultItem, _ name: (Slug) -> String) -> String {
    guard let signed = item.lastSigned else {
      return
        "Your previous permissions couldn’t be recovered. Open this item to set up “Always” again."
    }
    let bots = signed.everyBot ? ["Every bot, later ones too"] : signed.bots.map(name)
    let places = signed.places.map(VaultWords.name)
    var limit = item.kind == .card ? ", \(VaultWords.limit(item.limit))" : ""
    if let shops = item.limit?.shops, Set(shops) != Set(signed.places.compactMap(VaultWords.origin))
    {
      let names = shops.map { VaultWords.name(.site(SitePlace(origin: $0))) }
      limit += ", only at \(names.formatted(.list(type: .and)))"
    }
    return
      "\(bots.formatted(.list(type: .and))), at \(places.formatted(.list(type: .and)))\(limit)"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(
        Text("Turn on “Always” again?"),
        line: Text(
          verbatim: "\(why.line(items.count)) Only checked items go back to “Always”. "
            + "Keep “Ask me” to clear a reminder without changing access."))
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("turn_on.problem")
      }
      ForEach(items, id: \.id) { item in
        VStack(alignment: .leading, spacing: Space.s) {
          row(item)
          if item.choice == .ask {
            Pill(
              "Keep “Ask me”", symbol: Compat.isPhone ? "faceid" : "touchid", .pale,
              id: "turn_on.ask.\(item.id)"
            ) { keepAsking(item) }
            .accessibilityLabel(Text(verbatim: "Keep “Ask me” for \(item.title)"))
          }
        }
      }
    }
  }

  private func row(_ item: VaultItem) -> some View {
    let needsLook = left.contains(item.id) || item.lastSigned == nil
    let isOn = !needsLook && !unticked.contains(item.id)
    return Button {
      tick(item.id)
    } label: {
      HStack(alignment: letters.isAccessibilitySize ? .top : .center, spacing: Space.m) {
        VaultFace(VaultWords.face(item), .small)
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: item.title).exactly().font(Letters.message.medium)
            .foregroundStyle(Tint.ink)
          Text(
            verbatim: left.contains(item.id)
              ? "This changed since then. Choose again on its page." : Self.line(item, name)
          )
          .exactly().font(Letters.second).foregroundStyle(Tint.text2)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if !needsLook {
          Image(systemName: isOn ? "checkmark.circle.fill" : "circle")
            .font(Letters.tileSymbol).foregroundStyle(isOn ? Tint.ink : Tint.faint)
            .accessibilityHidden(true)
        }
      }
      .frame(minHeight: Size.touch)
    }
    .buttonStyle(RowStyle()).disabled(needsLook)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isOn ? .isSelected : [])
    .accessibilityIdentifier("turn_on.\(item.id)")
  }
}
