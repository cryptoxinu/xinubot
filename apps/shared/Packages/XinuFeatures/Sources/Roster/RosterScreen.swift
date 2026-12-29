import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuRooms
import XinuStore
import XinuSync

/// All bots. The pinned ones stand large on top, and one pill at the foot opens everything that waits.
public struct RosterScreen: View {
  private let model: RosterModel
  private let rooms: RoomsModel
  private let stage: Stage
  private let go: (Place) -> Void
  @State private var isSearching = false
  @State private var search = ""
  @FocusState private var isTyping: Bool
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(
    model: RosterModel, rooms: RoomsModel, stage: Stage, go: @escaping (Place) -> Void
  ) {
    self.model = model
    self.rooms = rooms
    self.stage = stage
    self.go = go
  }

  public var body: some View {
    ScrollView {
      LazyVStack(spacing: 0) {
        if isSearching {
          let archived = model.archived(matching: search)
          rows(found)
          if let kept { foundViews(kept) }
          FoundTrackers(found: foundTrackers, go: go)
          FoundSystems(found: foundSystems, go: go)
          if found.isEmpty, foundKept.isEmpty, foundTrackers.isEmpty, foundSystems.isEmpty,
            archived.isEmpty
          {
            nothingFound
          }
          ArchivedBots(bots: archived, workspace: model.workspace, stage: stage)
        } else {
          if isEmpty, textSize.isAccessibilitySize { empty }
          if isWaiting { ComingRows("Your bots are on their way").transition(.opacity) }
          if !model.pinned.isEmpty { pins }
          if hasBots, model.today.today != nil { TodayStrip(roster: model) { go(.today) } }
          if let kept { KeptTiles(model: kept, roster: model, stage: stage, go: go) }
          // On the Mac the house has a mark of its own at the foot of the sidebar.
          if Compat.isPhone, rooms.hasDevices { RoomsStrip(model: rooms) { go(.rooms) } }
          rows(model.others)
        }
      }
      .padding(.top, Space.m).padding(.bottom, Space.xxl)
    }
    .swipeActionsContainer()
    .task(id: isSearching) { if isSearching { await TrackersModel.on(stage)?.load() } }
    .task(id: isSearching) {
      if isSearching { await SystemsModel(bot: nil, stage: stage).load() }
    }
    .accessibilityIdentifier("roster")
    .overlay {
      if isEmpty, !textSize.isAccessibilitySize { empty.padding(.bottom, Size.emptyLift) }
    }
    .overlay(alignment: .bottom) { if model.needsCount > 0, stage.done == nil { needs } }
    .overlay(alignment: .bottomLeading) {
      // On the phone it is on the owner's own page.
      if !Compat.isPhone {
        RoundButton("Vault", "lock", id: "roster.vault") { go(.vault) }
          .padding(.leading, Space.m).padding(.bottom, Space.composer)
      }
    }
    .saysDone(stage)
    .safeAreaBar(edge: .top, spacing: 0) {
      VStack(spacing: Space.hair) {
        header
        LinkBanner(workspace: model.workspace, stage: stage)
        KeyBanner(workspace: model.workspace)
        if let earlier = model.workspace.earlier { EarlierMacBanner(earlier: earlier) }
        LeftOverBanner(workspace: model.workspace) { go(.leftOver) }
        AlarmBanner(workspace: model.workspace, go: go)
      }
      .padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    .alert("The list changed on another device", isPresented: lost) {
      Button("OK") {}
    } message: {
      Text("Here is the newest one. Make your change again if you still want it.")
    }
  }

  private var lost: Binding<Bool> {
    Binding(get: { model.lostChange }, set: { model.lostChange = $0 })
  }

  // MARK: The header

  @ViewBuilder private var header: some View {
    if isSearching {
      HeaderBar {
        SearchField(text: $search, isTyping: $isTyping)
        RoundButton("Close the search", "xmark", id: "roster.search.close") { look(false) }
      }
    } else {
      HeaderBar {
        RoundButton("You", "person", id: "roster.you") { go(.you) }
      } trailing: {
        if hasBots {
          RoundButton("Search", "magnifyingglass", id: "roster.search") { look(true) }
        }
        RoundButton("New bot", "plus", id: "roster.new_bot") { go(.newBot) }
      }
    }
  }

  private func look(_ on: Bool) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isSearching = on }
    search = ""
    isTyping = on
  }

  /// The hidden ones are found here and nowhere else.
  private var found: [RosterModel.Entry] {
    let words = search.trimmingCharacters(in: .whitespaces)
    let all = model.pinned + model.others + model.hidden
    guard !words.isEmpty else { return all }
    return all.filter {
      $0.face.name.localizedStandardContains(words)
        || model.line($0).words.localizedStandardContains(words)
    }
  }

  private var foundKept: [KeptView] { kept?.found(search) ?? [] }

  private var foundTrackers: TrackersFound {
    TrackersModel.on(stage)?.found(search) ?? TrackersFound()
  }

  private var foundSystems: SystemsFound { SystemsModel.found(search, on: stage) }

  private func foundViews(_ kept: KeptViewsModel) -> some View {
    ForEach(foundKept, id: \.id) { view in
      let bot = model.face(of: view)
      Button {
        go(.view(view.id))
      } label: {
        ListRow(Text(verbatim: view.name), line: Text(verbatim: bot.name)) {
          Avatar(bot, size: Size.Avatar.row)
        }
      }
      .buttonStyle(RowStyle())
      .contextMenu { KeptViewItems(id: view.id, bot: bot, model: kept, stage: stage) }
      .accessibilityIdentifier("found.view.\(view.id)")
    }
  }

  private var nothingFound: some View {
    Text("Nothing matches").font(Letters.second).foregroundStyle(Tint.text2)
      .padding(.top, Space.xxl)
  }

  // MARK: The bots

  private var pins: some View {
    let column = GridItem(.flexible(), spacing: 0, alignment: .top)
    let count = textSize.isAccessibilitySize ? (textSize >= .accessibility4 ? 1 : 2) : 3
    return LazyVGrid(
      columns: Array(repeating: column, count: count), spacing: Space.l
    ) {
      ForEach(model.pinned) { entry in
        PinnedBot(entry: entry, model: model) { open(entry) }
          .contextMenu { menu(entry) }
      }
    }
    .padding(.horizontal, Space.chatSide).padding(.bottom, Corner.menu)
  }

  private func rows(_ entries: [RosterModel.Entry]) -> some View {
    ForEach(entries) { entry in
      BotRow(entry: entry, model: model) { open(entry) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
          hide(entry).tint(Tint.fill)
          pin(entry).tint(Tint.fill)
        }
        .contextMenu { menu(entry) }
    }
  }

  @ViewBuilder private func menu(_ entry: RosterModel.Entry) -> some View {
    pin(entry)
    hide(entry)
    Divider()
    ForEach(entry.bot.spaces, id: \.self) { space in
      Button("New thread in \(Words.space(space))", systemImage: "square.and.pencil") {
        start(entry, space)
      }
    }
  }

  private func pin(_ entry: RosterModel.Entry) -> some View {
    Button(entry.isPinned ? "Unpin" : "Pin", systemImage: entry.isPinned ? "pin.slash" : "pin") {
      Task { await model.pin(entry.id, !entry.isPinned) }
    }
  }

  private func hide(_ entry: RosterModel.Entry) -> some View {
    let on = model.hidden.contains(entry)
    return Button(on ? "Show" : "Hide", systemImage: on ? "eye" : "eye.slash") {
      Task { await model.hide(entry.id, !on) }
    }
  }

  // MARK: What waits, and nothing

  private var needs: some View {
    NeedPill(count: model.needsCount, bots: model.needing, id: "roster.needs") { go(.inbox) }
      .padding(.bottom, Space.composer)
      .frame(maxWidth: .infinity)
      .background(alignment: .bottom) { FlowFade() }
      .ignoresSafeArea(.container, edges: .bottom)
      .transition(.opacity)
  }

  private var hasBots: Bool {
    !(model.pinned.isEmpty && model.others.isEmpty && model.hidden.isEmpty)
  }

  /// Said only when the Mac has said so, or when nothing can come from it now.
  private var isEmpty: Bool {
    model.isLoaded && !hasBots && (model.isKnown || !model.workspace.link.canBring)
  }

  private var isWaiting: Bool { !hasBots && !isEmpty }

  /// It stands above the middle of the page, and at large letters in the list, where it can be scrolled.
  private var empty: some View { NoBots(link: model.workspace.link) }

  // MARK: Going there

  private func open(_ entry: RosterModel.Entry) {
    if let thread = entry.toOpen {
      go(.thread(thread.id))
    } else if let space = entry.bot.spaces.first {
      start(entry, space)
    }
  }

  private func start(_ entry: RosterModel.Entry, _ space: Slug) {
    Task {
      do { go(.thread(try await model.newThread(with: entry.bot, in: space))) } catch {
        stage.problem = Words.problem(error)
      }
    }
  }
}
