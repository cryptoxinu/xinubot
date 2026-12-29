import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// All bots at the left of the Mac's window: the pinned ones on top, and at the foot what waits for the owner.
struct Sidebar: View {
  let model: RosterModel
  let stage: Stage
  @Bindable var desk: Desk
  @State private var search = ""
  @FocusState private var isTyping: Bool
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?
  @Environment(\.meetingDesk) private var meetings
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(spacing: 0) {
      top
      ScrollView {
        LazyVStack(spacing: 0) {
          if desk.isSearching {
            let archived = model.archived(matching: search)
            rows(found)
            GoRows(places: foundPlaces, desk: desk) { desk.isSearching = false }
            if let kept {
              KeptSideRows(
                model: kept, views: foundKept, roster: model, stage: stage, desk: desk)
            }
            FoundSideTrackers(found: foundTrackers, roster: model, desk: desk)
            FoundSideSystems(found: foundSystems, roster: model, desk: desk)
            if found.isEmpty, foundPlaces.isEmpty, foundKept.isEmpty, foundTrackers.isEmpty,
              foundSystems.isEmpty, archived.isEmpty
            {
              Text("Nothing matches").font(Letters.second).foregroundStyle(Tint.text2)
                .padding(.top, Space.xl)
            }
            ArchivedBots(bots: archived, workspace: model.workspace, stage: stage)
          } else if desk.unreadOnly {
            let unread = model.unread
            UnreadHead(isEmpty: unread.isEmpty) { desk.toggleUnread() }
            rows(unread)
          } else {
            if !model.pinned.isEmpty || desk.dragged != nil { pins }
            if !model.entries.isEmpty, model.today.today != nil {
              TodaySideRow(roster: model, isOpen: desk.spot == .page(.today)) {
                desk.go(to: .today)
              }
            }
            if let kept {
              KeptSideRows(
                model: kept, views: kept.onHome, roster: model, stage: stage, desk: desk)
            }
            rows(model.others, isOrdered: true)
          }
        }
        .padding(.bottom, Space.l)
      }
      .scrollEdgeEffectStyle(.soft, for: .vertical)
      // Rows end softly above the foot, not in the middle of a line.
      .overlay(alignment: .bottom) {
        LinearGradient(
          colors: [Tint.side.opacity(0), Tint.side], startPoint: .top, endPoint: .bottom
        )
        .frame(height: Space.l).allowsHitTesting(false)
      }
      .task(id: desk.isSearching) {
        if desk.isSearching { await TrackersModel.on(stage)?.load() }
      }
      .task(id: desk.isSearching) {
        if desk.isSearching { await SystemsModel(bot: nil, stage: stage).load() }
      }
      .accessibilityIdentifier("roster")
      // While something is dragged the pointer is told of nowhere, so a pointer in here says that the drag is over. That
      // it left is said as the drag begins.
      .onContinuousHover { if case .active = $0, desk.dragged != nil { desk.dragged = nil } }
      notes.padding(.horizontal, Space.s)
      foot
    }
    .background(Tint.side)
    .alert("The list changed on another device", isPresented: lost) {
      Button("OK") {}
    } message: {
      Text("Here is the newest one. Make your change again if you still want it.")
    }
  }

  private var lost: Binding<Bool> {
    Binding(get: { model.lostChange }, set: { model.lostChange = $0 })
  }

  // MARK: The top

  /// The three buttons of the window stand at its left.
  private var top: some View {
    VStack(spacing: 0) {
      buttons
      if desk.isSearching {
        SideSearch(text: $search, isTyping: $isTyping, id: "roster.search.text")
          .takesKeyboard(calls: desk.searches, $isTyping)
          .padding(.horizontal, Space.m).padding(.bottom, Space.s)
          .onSubmit { goToFirst() }
          .onDisappear { search = "" }
          .transition(.opacity)
      }
    }
    .animation(Motion.unless(reduceMotion), value: desk.isSearching)
  }

  private var buttons: some View {
    HStack(spacing: Space.tight) {
      Spacer(minLength: 0)
      RoundButton("Search", "magnifyingglass", id: "roster.search") {
        if desk.isSearching { desk.isSearching = false } else { desk.search() }
      }
      Menu {
        Button("New bot…", systemImage: "plus") { desk.go(to: .newBot) }
          .accessibilityIdentifier("roster.new_bot")
        Divider()
        ForEach(model.pinned + model.others) { entry in
          ForEach(entry.bot.spaces, id: \.self) { space in
            Button(
              entry.bot.spaces.count > 1
                ? "Talk with \(entry.face.name), \(Words.space(space))"
                : "Talk with \(entry.face.name)"
            ) { desk.start(entry.bot, in: space) }
            .disabled(!model.workspace.link.isLive)
          }
        }
      } label: {
        RoundLabel("New talk or bot", "plus")
      }
      .menuIndicator(.hidden).buttonStyle(.plain).help("New talk or bot")
      .accessibilityIdentifier("roster.new")
    }
    .padding(.horizontal, Space.m)
    .frame(height: Size.Mac.top)
    .contentShape(.rect)
    .dragsWindow()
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

  private var foundPlaces: [GoPlace] {
    GoPlace.found(search, in: model, hasRooms: desk.hasRooms, hasScreen: desk.hasScreen)
  }

  /// Return opens the row that stands first, whatever it is.
  private func goToFirst() {
    if let bot = found.first { return open(bot) }
    let trackers = foundTrackers
    if let place = foundPlaces.first {
      desk.go(place.spot)
    } else if let view = foundKept.first {
      desk.go(to: .view(view.id))
    } else if trackers.hasList {
      desk.go(to: .surface(TrackersSurface.route()))
    } else if let tracker = trackers.trackers.first {
      desk.go(to: .surface(TrackerPlaces.route(tracker)))
    } else {
      return
    }
    desk.isSearching = false
  }

  private var foundKept: [KeptView] { kept?.found(search) ?? [] }

  private var foundTrackers: TrackersFound {
    TrackersModel.on(stage)?.found(search) ?? TrackersFound()
  }

  private var foundSystems: SystemsFound { SystemsModel.found(search, on: stage) }

  // MARK: The bots

  private var pins: some View {
    HStack(alignment: .top, spacing: Space.hair) {
      ForEach(model.pinned) { entry in
        let state = model.state(entry)
        let isOpen = desk.bot == entry.id
        Button {
          open(entry)
        } label: {
          SidePin(entry.face, state: state, isOpen: isOpen)
        }
        .buttonStyle(HoverStyle(.pin, isOpen: isOpen))
        .contextMenu { menu(entry) }
        .modifier(BotTarget(entry: entry, model: model, desk: desk, isOrdered: true))
        .help(model.line(entry).words)
        .botLabel(entry, state: state, line: model.line(entry), time: nil)
        .accessibilityAddTraits(isOpen ? .isSelected : [])
      }
      // One or two pinned bots stay as wide as three would make them.
      ForEach(model.pinned.count..<RosterModel.large, id: \.self) { place in
        if place == model.pinned.count, takesPin {
          PinPlace(desk: desk)
        } else {
          Color.clear.frame(maxWidth: .infinity, maxHeight: 0)
        }
      }
    }
    .padding(.horizontal, Space.ten).padding(.top, Space.xs).padding(.bottom, Space.s)
  }

  private var takesPin: Bool { desk.dragged.map { !model.pins.contains($0) } ?? false }

  private func rows(_ entries: [RosterModel.Entry], isOrdered: Bool = false) -> some View {
    ForEach(entries) { entry in
      let state = model.state(entry)
      let line = model.line(entry)
      let time = entry.newest?.last.map {
        Words.when(Date(millis: $0.createdAt), now: model.workspace.now())
      }
      let isOpen = desk.bot == entry.id
      Button {
        open(entry)
      } label: {
        SideRow(entry.face, state: state, line: line.words, rank: line.rank.loudness, time: time)
      }
      .buttonStyle(HoverStyle(.row, isOpen: isOpen))
      .padding(.horizontal, Space.s)
      .contextMenu { menu(entry) }
      .modifier(BotTarget(entry: entry, model: model, desk: desk, isOrdered: isOrdered))
      .botLabel(entry, state: state, line: line, time: time)
      .accessibilityAddTraits(isOpen ? .isSelected : [])
    }
  }

  private func open(_ entry: RosterModel.Entry) {
    desk.open(entry)
    desk.isSearching = false
  }

  @ViewBuilder private func menu(_ entry: RosterModel.Entry) -> some View {
    let isHidden = model.hidden.contains(entry)
    Button(entry.isPinned ? "Unpin" : "Pin", systemImage: entry.isPinned ? "pin.slash" : "pin") {
      Task { await model.pin(entry.id, !entry.isPinned) }
    }
    if entry.isPinned {
      Button("Move up", systemImage: "arrow.up") { Task { await model.move(entry.id, -1) } }
        .disabled(model.neighbour(of: entry.id, -1) == nil)
      Button("Move down", systemImage: "arrow.down") { Task { await model.move(entry.id, 1) } }
        .disabled(model.neighbour(of: entry.id, 1) == nil)
    }
    Button(isHidden ? "Show" : "Hide", systemImage: isHidden ? "eye" : "eye.slash") {
      Task { await model.hide(entry.id, !isHidden) }
    }
    Divider()
    ForEach(entry.bot.spaces, id: \.self) { space in
      Button("New talk in \(Words.space(space))", systemImage: "square.and.pencil") {
        desk.start(entry.bot, in: space)
      }
    }
  }

  // MARK: The foot

  /// What concerns the whole app and no single bot.
  private var notes: some View {
    VStack(spacing: Space.tight) {
      if let meetings { MeetingBar(desk: meetings) { desk.go(.thread($0)) } }
      KeyBanner(workspace: model.workspace)
      if let earlier = model.workspace.earlier { EarlierMacBanner(earlier: earlier) }
      LeftOverBanner(workspace: model.workspace) { desk.go(to: .leftOver) }
      AlarmBanner(workspace: model.workspace) { desk.go(to: $0) }
    }
  }

  /// The words give way to the marks. The number stays.
  private var foot: some View {
    ViewThatFits(in: .horizontal) {
      marks(isShort: false)
      marks(isShort: true)
    }
    .padding(.horizontal, Space.m).padding(.top, Space.ten).padding(.bottom, Space.m)
  }

  private func marks(isShort: Bool) -> some View {
    HStack(spacing: Space.xs) {
      if model.needsCount > 0 {
        NeedPill(
          count: model.needsCount, bots: model.needing, isShort: isShort, id: "roster.needs"
        ) {
          desk.go(.inbox)
        }
        .transition(.opacity)
      }
      Spacer(minLength: 0)
      if desk.hasRooms {
        FlatButton(
          "Rooms", "square.split.2x2", isOpen: desk.spot == .page(.rooms), id: "roster.rooms"
        ) { desk.go(to: .rooms) }
      }
      screen("Vault", "lock", Desk.vault)
      screen("Routines", "repeat", Desk.routines)
      FlatButton(
        "Settings", "slider.horizontal.3", isOpen: desk.isInSettings, id: "roster.settings"
      ) { desk.goToSettings() }
    }
  }

  /// Nothing stands here for a screen that the app does not have yet.
  @ViewBuilder private func screen(
    _ name: LocalizedStringKey, _ symbol: String, _ surface: String
  ) -> some View {
    if stage.catalog.hasSurface(surface) {
      let route = SurfaceRoute(surface: surface)
      FlatButton(name, symbol, isOpen: desk.spot == .screen(route), id: "roster.\(surface)") {
        desk.go(.screen(route))
      }
    }
  }
}

extension RosterModel.Line.Rank {
  var loudness: SideRow.Rank {
    switch self {
    case .plain: .plain
    case .unread: .unread
    case .needs: .needs
    }
  }
}
