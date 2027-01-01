import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What the vault keeps, and beside each thing whether bots may use it. No value is ever here.
struct VaultList: View {
  let workspace: Workspace
  let selected: ItemId?
  let open: (ItemId) -> Void
  let add: () -> Void
  let show: (SurfaceRoute) -> Void
  @State private var isSearching = false
  @State private var search = ""
  @FocusState private var isTyping: Bool
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var desk: VaultDesk { workspace.secrets }

  var body: some View {
    ScrollView {
      if !isSearching {
        VaultCalls(
          calls: VaultCall.all(
            desk.content, desk.devices, canApprove: workspace.canApprove,
            removed: desk.stillInBackups),
          read: desk.backupsAreRead, open: show
        )
        .padding(.bottom, Space.s)
      }
      VaultRows(
        content: desk.content, state: state, search: isSearching ? search : "",
        selected: selected, open: open, add: add, again: desk.refresh,
        openers: isSearching || !desk.content.isSetUp
          ? nil : { show(SurfaceRoute(surface: VaultOpeners.id)) },
        copy: isSearching || !desk.content.opens || desk.content.items.isEmpty
          ? nil : { show(SurfaceRoute(surface: VaultCopy.id)) }
      )
      .padding(.bottom, Space.xxl)
    }
    .safeAreaBar(edge: .top, spacing: 0) { header.padding(.bottom, Space.tight) }
    .background(Tint.canvas)
    .accessibilityElement(children: .contain).accessibilityIdentifier("vault")
    .task { desk.refresh() }
  }

  private var state: VaultRows.Reading {
    if desk.content.isRead { return .read }
    if desk.hasFailed { return .failed }
    return workspace.link.canBring ? .coming : .outOfReach
  }

  @ViewBuilder private var header: some View {
    if isSearching {
      HeaderBar {
        SearchField(text: $search, isTyping: $isTyping)
        RoundButton("Close the search", "xmark", id: "vault.search.close") { look(false) }
      }
    } else {
      HeaderBar {
        if Compat.isPhone {
          RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
        }
        TitlePill("Vault")
      } trailing: {
        if !desk.content.items.isEmpty {
          RoundButton("Search", "magnifyingglass", id: "vault.search") { look(true) }
        }
        RoundButton("Add to the vault", "plus", id: "vault.add", action: add)
      }
    }
  }

  private func look(_ on: Bool) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isSearching = on }
    search = ""
    isTyping = on
  }
}

/// The rows by kind, or the words for why there are none.
struct VaultRows: View {
  enum Reading { case coming, read, failed, outOfReach }

  let content: VaultContent
  let state: Reading
  let search: String
  let selected: ItemId?
  let open: (ItemId) -> Void
  let add: () -> Void
  let again: () -> Void
  /// Leads to who can open the vault.
  var openers: (() -> Void)?
  /// Leads to the copy in a file.
  var copy: (() -> Void)?

  @Environment(\.dynamicTypeSize) private var letters

  var body: some View {
    let found = found
    LazyVStack(alignment: .leading, spacing: 0) {
      if state == .read {
        NotYet().padding(.horizontal, Space.page).padding(.vertical, Space.s)
      }
      if state == .coming {
        ComingRows("Your vault is on its way")
      } else if state != .read {
        nothing(
          "The vault cannot be read",
          state == .failed
            ? "Your Mac answered with an error."
            : "It shows up when your Mac can be reached.")
        if state == .failed {
          Pill("Try again", id: "vault.again", action: again).frame(maxWidth: .infinity)
            .padding(.top, Space.page)
        }
      } else if content.items.isEmpty {
        if content.elsewhere > 0 || content.unseen != nil || content.notYours != nil {
          nothing(
            "Nothing to show here", "What is in your vault can’t be seen on this device.")
        } else {
          nothing(
            "Nothing in the vault yet",
            "Passwords, cards and codes that you give a bot are kept here. You decide what bots may use."
          )
        }
        Pill("Add something", id: "vault.first", action: add).frame(maxWidth: .infinity)
          .padding(.top, Space.page)
      } else if found.isEmpty {
        Text("Nothing matches").font(Letters.second).foregroundStyle(Tint.text2)
          .frame(maxWidth: .infinity).padding(.top, Space.xxl)
      } else {
        ForEach(found, id: \.group) { group, items in
          GroupLabel(
            LocalizedStringKey(group.title(items)),
            note: group == found.first?.group ? "Bots may use" : nil)
          ForEach(items, id: \.id) { row($0) }
        }
      }
      if state == .read {
        if search.isEmpty, content.elsewhere > 0 {
          NoteLine(symbol: "eye.slash", text: Text(verbatim: Self.elsewhere(content.elsewhere)))
            .padding(.horizontal, Space.page).padding(.top, Space.l)
            .accessibilityIdentifier("vault.elsewhere")
        }
        if let openers {
          page(
            "key.horizontal", "Who can open it", "Your devices and your recovery key",
            id: "vault.openers", openers
          )
          .padding(.top, Space.l)
        }
        if let copy {
          page(
            "square.and.arrow.down", "Save a copy", "One locked file with everything in it",
            id: "vault.copy", copy)
        }
      }
    }
  }

  /// Which device it is, and what the things are, stays there.
  static func elsewhere(_ count: Int) -> String {
    count == 1
      ? "One more can be seen only on another of your devices. It came from a private chat there."
      : "\(count) more can be seen only on another of your devices. They came from private chats there."
  }

  private func page(
    _ symbol: String, _ name: LocalizedStringKey, _ line: LocalizedStringKey, id: String,
    _ show: @escaping () -> Void
  ) -> some View {
    Button(action: show) {
      ListRow(Text(name), line: Text(line)) {
        Tile(symbol)
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
          .accessibilityHidden(true)
      }
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier(id)
  }

  private var found: [(group: VaultGroup, items: [VaultItem])] {
    let words = search.trimmingCharacters(in: .whitespaces)
    let items =
      words.isEmpty ? content.items : content.items.filter { VaultWords.matches($0, words) }
    let groups = Dictionary(grouping: items) { VaultGroup($0.kind) }
    return VaultGroup.allCases.compactMap { group in groups[group].map { (group, $0) } }
  }

  private func row(_ item: VaultItem) -> some View {
    Button {
      open(item.id)
    } label: {
      ListRow(Text(verbatim: item.title), line: Text(verbatim: VaultWords.hint(item))) {
        VaultFace(VaultWords.face(item))
      } end: {
        Text(verbatim: VaultWords.state(item))
          .fontWeight(item.choice == .always ? .medium : nil)
          .foregroundStyle(item.choice == .always ? Tint.ink : Tint.text2)
      }
      .lineLimit(letters.isAccessibilitySize ? nil : 1)
      .background(item.id == selected ? Tint.fill : .clear)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(item.id == selected ? [.isButton, .isSelected] : .isButton)
    .accessibilityLabel(
      "\(item.title), \(VaultWords.hint(item)), bots may use: \(VaultWords.state(item))"
    )
    .accessibilityIdentifier("vault.item.\(item.id)")
  }

  private func nothing(_ title: LocalizedStringKey, _ line: LocalizedStringKey) -> some View {
    VStack(spacing: Space.card) {
      HStack(spacing: Space.s) {
        VaultFace(.paper)
        VaultFace(.card, .page)
        VaultFace(.code)
      }
      HeroWords(title: Text(title), line: Text(line))
    }
    .frame(maxWidth: .infinity)
    .padding(.horizontal, Space.xl).padding(.top, Size.emptyLift / 2)
  }
}

/// The vault as a place: the list on the phone, and on the Mac the list with the picked item beside it.
struct VaultPlaceView: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  @State var opened: ItemId?
  @State private var isAdding = false
  /// A text or a file that the owner let go over the vault (L84a, rule 7).
  @State private var dropped: Dropped?
  @State private var isUnderDrop = false
  let go: (Place) -> Void

  private struct Dropped {
    let id = UUID()
    let item: PickedItem
  }

  var body: some View {
    if Compat.isPhone {
      VaultList(workspace: workspace, selected: nil) {
        go(.vaultItem($0))
      } add: {
        go(.vaultAdd)
      } show: {
        stage.surface = $0
      }
    } else {
      HStack(spacing: 0) {
        VaultList(workspace: workspace, selected: isAdding ? nil : opened) {
          opened = $0
          isAdding = false
        } add: {
          (isAdding, dropped) = (true, nil)
        } show: {
          stage.surface = $0
        }
        .frame(width: Size.list)
        Group {
          if isAdding {
            VaultAdd(workspace: workspace, dropped: dropped?.item) {
              opened = $0
              isAdding = false
            } review: {
              stage.surface = SurfaceRoute(surface: VaultUnseenSheet.id)
            }
            .id(dropped?.id)
          } else if let opened {
            VaultItemPage(id: opened, workspace: workspace, bots: roster.faces) {
              self.opened = nil
            }
            .id(opened)
          } else {
            ContentUnavailableView("Choose something", systemImage: "lock")
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Tint.side)
      }
      .overlay { if isUnderDrop { DropHere() } }
      .onDrop(of: [.item], isTargeted: takesDrops ? $isUnderDrop : nil) { things in
        // One at a time, so that each is seen before it goes in.
        guard takesDrops, things.count == 1, let first = things.first else { return false }
        (isAdding, dropped) = (true, Dropped(item: PickedItem(first)))
        return true
      }
    }
  }

  private var takesDrops: Bool { VaultScan.isOn && !workspace.isTryOut }
}

/// Lies over the vault while something is held above it.
private struct DropHere: View {
  var body: some View {
    HeroWords(
      title: Text("Let go to put it into the vault"),
      line: Text("This Mac reads it by itself. No AI model sees it.")
    )
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tint.canvas)
    .allowsHitTesting(false)
  }
}
