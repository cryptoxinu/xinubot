import Foundation
import Look
import Observation
import XinuCards
import XinuProtocol
import XinuRooms
import XinuSync

/// What the window of the Mac shows, for the window itself and for the menus of the app.
@MainActor @Observable
public final class Desk {
  /// What fills the middle.
  public enum Spot: Hashable, Sendable {
    case thread(ThreadId)
    case inbox
    /// The page of a bot, or one of those behind the button for the settings.
    case page(Place)
    /// A list with the picked item beside it: the vault, what a bot can do.
    case screen(SurfaceRoute)
  }

  /// The screens of other lanes that this window has a button for. What else lies beside the talk or in its place says so
  /// itself, with `Surface.place`.
  public nonisolated static let computer = ComputerSurface.id
  public nonisolated static let comparison = "comparison"
  public nonisolated static let vault = "vault"
  public nonisolated static let routines = "routines"
  public nonisolated static let systems = SystemsSurface.id
  public nonisolated static let canDo = "can-do"

  public internal(set) var spot: Spot?
  /// Beside the middle, one at a time.
  public internal(set) var panel: SurfaceRoute?
  /// The panel fills the window. For a computer it means that the owner has it.
  public internal(set) var isFull = false
  /// The owner's wish. A window without room for it lays the sidebar over the rest.
  public internal(set) var wantsSidebar = true
  public internal(set) var sidebarFloats = false
  public internal(set) var isSearching = false
  /// Each step asks the search field for the keyboard.
  private(set) var searches = 0
  /// A decision to sign is open. Until it is answered nothing else in the window or the menus acts.
  public internal(set) var isSigning = false
  /// What is looked for in the open talk.
  let find = TalkFind()
  /// The same for each talk that has a window of its own.
  @ObservationIgnored private var finds: [OwnWindow: TalkFind] = [:]
  /// The window of its own that has the keyboard. Nil: the main one, or none.
  private(set) var ownFront: OwnWindow?
  /// The window of a kept view that has the keyboard. No talk is in it.
  private var keptFront: ViewId?
  /// The sidebar shows only the bots with something new.
  public internal(set) var unreadOnly = false
  /// The bot that is dragged in the sidebar. A drag that was given up tells nobody, so it stays until the pointer moves
  /// over the sidebar again.
  var dragged: Slug?
  /// A key asked for it, and the window asks once more.
  var asks: MacAsk?
  /// Answered with "Not now" from a key, until the list comes without them.
  var putOff: Set<CardId> = []
  /// Each step asks the composer for the keyboard.
  private(set) var writes = 0
  /// The way back: every place since the last talk.
  private var trail: [(spot: Spot, library: LibrarySelection?)] = []
  private(set) var library: LibrarySelection?
  /// Nobody has gone anywhere yet, so the window may choose what it shows.
  private(set) var isAsOpened = true
  /// Demo screens belong to the app, even when a kept window comes back before the main one.
  @ObservationIgnored var extras: [Registration] = []
  @ObservationIgnored weak var stage: Stage?
  var roster: RosterModel?
  package var rooms: RoomsModel?
  var width: CGFloat = 0
  /// Where the owner was reading in each talk. One that shows its end is not in it.
  @ObservationIgnored var reading: [ThreadId: ReadingPlace] = [:]
  /// In a window that has room for either the list or its item, the item is there once it was picked.
  private(set) var showsItem = false

  public init() {}

  /// Either window can open first. The windows keep the stage alive, never the menus behind the lock.
  func sharedStage(for workspace: Workspace) -> Stage {
    if let stage, stage.host === workspace { return stage }
    let catalog = Catalog(registrations + extras)
    catalog.check()
    let shared = Stage(host: workspace, catalog: catalog)
    stage = shared
    return shared
  }

  // MARK: Behind the lock

  /// The app closed itself. The place stays for the way back. The names in the menus do not.
  func rest() {
    (stage, roster, rooms) = (nil, nil, nil)
    (isSigning, isSearching, sidebarFloats) = (false, false, false)
    (asks, putOff, dragged) = (nil, [], nil)
    find.close()
    (finds, ownFront, keptFront) = ([:], nil, nil)
  }

  /// This pairing is over, and the next one begins at its own start.
  func forget() {
    rest()
    (spot, panel, isFull, showsItem) = (nil, nil, false, false)
    (trail, reading) = ([], [:])
    library = nil
    isAsOpened = true
  }

  // MARK: Going there

  public func go(_ spot: Spot) {
    guard !isSigning else { return }
    isAsOpened = false
    var restoring: LibrarySelection?
    if spot != self.spot {
      if case .thread = spot {
        trail = []
      } else if let known = trail.firstIndex(where: { $0.spot == spot }) {
        restoring = trail[known].library
        trail.removeSubrange(known...)
      } else if let now = self.spot {
        trail.append((now, library))
      }
    }
    show(spot, restoring: restoring)
  }

  private func show(_ spot: Spot, restoring selection: LibrarySelection?) {
    if spot != self.spot {
      find.close()
      if case .page(.library(let bot)) = spot {
        library = selection ?? LibrarySelection(bot: bot, roster: roster)
      } else {
        library = nil
      }
      // A panel belongs to the talk that it was opened from.
      panel = nil
      isFull = false
      showsItem = false
    }
    self.spot = spot
    sidebarFloats = false
    if case .thread = spot { write() }
  }

  /// The talk that the window begins with.
  func openByItself(_ entry: RosterModel.Entry) {
    open(entry)
    isAsOpened = true
  }

  /// The window of a pairing stands, and nothing is being signed.
  public var isReady: Bool { roster != nil && !isSigning }

  public var isInTalk: Bool { openTalk != nil }
  public var openTalk: ThreadId? { if case .thread(let id)? = spot { id } else { nil } }

  public func goToMeetings() { go(to: .surface(MeetingsSurface.route())) }

  /// A page under a talk, or an item that took the place of its list. The list itself has its own way out, and so have
  /// the rooms, which the sidebar leads to.
  var canGoBack: Bool {
    switch spot {
    case .page(.rooms): false
    case .page: !trail.isEmpty
    default: itemIsAlone
    }
  }

  /// Leaves a page for the one before it, and an item for its list.
  public func back() {
    guard !isSigning else { return }
    if itemIsAlone {
      showsItem = false
    } else if let before = trail.popLast() {
      show(before.spot, restoring: before.library)
    }
  }

  /// The window is too narrow for a list with its item beside it, as with very large letters.
  var isOneAtATime: Bool { width > 0 && width < Size.list + Size.Mac.item }

  private var itemIsAlone: Bool {
    if case .screen? = spot { isOneAtATime && showsItem } else { false }
  }

  package func openItem() { showsItem = true }

  public func go(to place: Place) {
    switch place {
    case .thread(let id): go(.thread(id))
    case .inbox: go(.inbox)
    // A page that has a place of its own in the window goes there.
    case .surface(let route): if !take(route) { go(.page(place)) }
    default: go(.page(place))
    }
  }

  /// What a page asked for takes its place. The host may answer late: when the owner has left that page by then, they
  /// stay where they are.
  func replace(_ asking: Place, with new: Place) {
    guard isAt(asking), !isSigning else { return }
    let before = trail
    go(to: new)
    if !isInTalk { trail = before }
  }

  /// A page closes itself, once, and never another one.
  func leave(_ page: Place) { if isAt(page) { back() } }

  private func isAt(_ place: Place) -> Bool {
    spot == (place == .inbox ? .inbox : .page(place))
  }

  func showAbilities(of bot: Slug) {
    go(.screen(SurfaceRoute(surface: Self.canDo, parameters: ["bot": bot])))
  }

  var isInSettings: Bool {
    guard case .page(let place)? = spot else { return false }
    return switch place {
    case .thread, .inbox, .today, .heldBack, .activity, .bot, .card, .view, .rooms, .newBot,
      .shareBot, .addShared, .access(.some),
      .memory(.some):
      false
    case .library: library?.scope.bot == nil
    default: true
    }
  }

  /// Everything that is not a bot.
  public func goToSettings() { go(to: .you) }

  /// Without an answer of the house nothing leads to it. One without devices has the page where the first is added.
  public var hasRooms: Bool { rooms?.isKnown == true }

  /// The page for a new device lies over the rooms, where it will stand.
  public func addDevice() {
    guard !isSigning, hasRooms else { return }
    go(to: .rooms)
    rooms?.isAdding = true
  }

  public func hasScreen(_ surface: String) -> Bool { stage?.catalog.hasSurface(surface) == true }

  /// True when the route has its place in the window and is there now.
  func take(_ route: SurfaceRoute) -> Bool {
    // Asked for from a banner, it is the same page as the one behind "You".
    if route.surface == UpdateSurface.id {
      go(.page(.update))
      return true
    }
    switch stage?.catalog.place(of: route.surface) {
    case .beside:
      // Asked for from outside before a talk is open: there is nothing yet that it could lie beside.
      if spot == nil { return false }
      panel = route
      isFull = false
    case .middle: go(.screen(route))
    case .sheet, nil: return false
    }
    return true
  }

  // MARK: The panel, the sidebar and the composer

  public var isPlain: Bool { panel == nil }

  public func togglePanel(_ surface: String, _ parameters: [String: String] = [:]) {
    guard !isSigning, hasScreen(surface), case .thread(let thread)? = spot else { return }
    if panel?.surface == surface { return closePanel() }
    panel = SurfaceRoute(
      surface: surface, parameters: parameters.merging(["thread": thread]) { own, _ in own })
  }

  /// Gives the panel the whole window, or puts it back beside the talk.
  public func fill(_ on: Bool) { if !isSigning { isFull = on && panel != nil } }

  /// The bot's computer covers the window, the three buttons of the window included.
  public var isTakenOver: Bool { isFull && panel?.surface == Self.computer }

  /// A card that was opened whole. With a talk it was asked for by a link, and stands beside that one.
  func open(card: CardId, in thread: ThreadId?) {
    guard !isSigning else { return }
    if let thread { go(.thread(thread)) }
    panel = CardPanel.route(to: card, in: thread)
    isFull = false
  }

  public func closePanel() {
    guard !isSigning else { return }
    if isFull { isFull = false } else { panel = nil }
  }

  func plan(for main: CGFloat) -> DeskPlan {
    DeskPlan(width: width, wantsSidebar: wantsSidebar, panel: panelWidth, main: main)
  }

  var panelCoversTalk: Bool { plan(for: smallestMain).coversTalk }

  /// What lies behind a decision to sign, or behind a panel that needs its room, is out of reach.
  var isTalkBehind: Bool { isSigning || panel != nil && (isFull || panelCoversTalk) }
  var isSidebarBehind: Bool { isSigning || isTakenOver }

  private var panelWidth: DeskPlan.Panel? {
    guard let panel else { return nil }
    let place: SurfacePlace? =
      panel.surface == Stage.cardSurface ? .beside() : stage?.catalog.place(of: panel.surface)
    guard case .beside(let width, let least)? = place else { return nil }
    return DeskPlan.Panel(width: width, least: least)
  }

  var smallestMain: CGFloat {
    if case .screen? = spot { Size.list + Size.Mac.item } else { Size.Mac.chat }
  }

  public func toggleSidebar() {
    guard !isSigning else { return }
    let isDocked = plan(for: smallestMain).isDocked
    if isDocked {
      wantsSidebar = false
    } else if wantsSidebar || sidebarFloats {
      sidebarFloats.toggle()
    } else {
      wantsSidebar = true
      sidebarFloats = !plan(for: smallestMain).isDocked
    }
  }

  public func search() {
    guard !isSigning else { return }
    if !sidebarFloats && !plan(for: smallestMain).isDocked { toggleSidebar() }
    isSearching = true
    searches += 1
  }

  public func toggleUnread() { if !isSigning { unreadOnly.toggle() } }

  /// Looks through the talk that has the keyboard.
  public func findInTalk() { if !isSigning { findInFront?.open() } }
  public func findNext() { if !isSigning { findInFront?.next() } }

  /// Nil where nothing can be looked through.
  var findInFront: TalkFind? {
    guard let ownFront else { return isInTalk ? find : nil }
    return find(in: ownFront)
  }

  /// "Needs you" has no words to look through.
  func find(in window: OwnWindow) -> TalkFind? {
    guard case .thread = window else { return nil }
    if let known = finds[window] { return known }
    let new = TalkFind()
    finds[window] = new
    return new
  }

  // MARK: Windows of their own

  /// The keys of a talk go to the window that has the keyboard.
  public var isOwnInFront: Bool { ownFront != nil }
  public func cameToFront(_ window: OwnWindow) { ownFront = window }
  public func leftFront(_ window: OwnWindow) { if ownFront == window { ownFront = nil } }
  /// Another window than the main one has the keyboard.
  public var hasOtherInFront: Bool { ownFront != nil || keptFront != nil }
  public func cameToFront(kept view: ViewId) { keptFront = view }
  public func leftFront(kept view: ViewId) { if keptFront == view { keptFront = nil } }
  public func closed(_ window: OwnWindow) {
    leftFront(window)
    finds[window] = nil
  }

  /// Puts the keyboard into the composer.
  public func write() { writes += 1 }

  #if DEBUG
    /// The next computer in the panel is taken over at once, for a picture of that.
    public var takesComputer = false

    /// Opens the decision that waits in the open talk or on the page about updates, for a picture of the sheet.
    public func signFirst() {
      if case .page(.update)? = spot, let stage {
        let model = UpdateModel(stage: stage)
        Task {
          await model.read()
          if let step = model.look.step { await model.take(step) }
        }
        return
      }
      guard case .thread(let id)? = spot, let stage,
        let card = roster?.needs.first(where: { $0.threadId == id && $0.kind == "approval" })
      else { return }
      let status = CardStatus(state: card.state, link: .live, canApprove: true, now: Date())
      guard
        let action = stage.catalog.actions(card, status).first(where: {
          if case .sign = $0.effect { true } else { false }
        })
      else { return }
      Task { await stage.perform(action.effect, card: card) }
    }

    /// Opens the card that waits in the open talk, for a picture of the panel.
    public func openCard() {
      guard case .thread(let id)? = spot,
        let card = roster?.needs.first(where: { $0.threadId == id })
      else { return }
      stage?.open(card.id)
    }

    /// Nothing lies beside the place or over it, for a look at the next one.
    public func clear() {
      stage?.endSigning()
      rooms?.opened = nil
      (isSigning, isSearching, sidebarFloats, isFull, panel) = (false, false, false, false, nil)
    }
  #endif

  // MARK: The bots

  public struct Stop: Identifiable, Sendable {
    public let id: Slug
    public let name: String
  }

  /// The bots in the order of the sidebar.
  public var stops: [Stop] { entries.map { Stop(id: $0.id, name: $0.face.name) } }

  private var entries: [RosterModel.Entry] { roster.map { $0.pinned + $0.others } ?? [] }

  public var needsCount: Int { roster?.needsCount ?? 0 }

  /// The bot selected in the sidebar, including the current choice in the Library.
  public var bot: Slug? {
    switch spot {
    case .thread(let id): roster?.threads[id]?.thread.bot
    case .screen(let route): route.parameters["bot"]
    case .page(.library): library?.scope.bot
    case .page(.bot(let bot)), .page(.access(let bot?)), .page(.memory(let bot?)): bot
    default: nil
    }
  }

  public func face(_ bot: Slug?) -> BotFace {
    bot.flatMap { roster?.entry($0)?.face } ?? .app
  }

  public func open(_ bot: Slug) {
    if let entry = roster?.entry(bot) { open(entry) }
  }

  func open(_ entry: RosterModel.Entry) {
    guard !isSigning else { return }
    if let thread = entry.toOpen {
      go(.thread(thread.id))
    } else if let space = entry.bot.spaces.first {
      start(entry.bot, in: space)
    }
  }

  /// The bot below the open one, or above it.
  public func step(_ by: Int) {
    let bots = entries
    guard !bots.isEmpty else { return }
    let now = bots.firstIndex { $0.id == bot }
    let next = now.map { min(max($0 + by, 0), bots.count - 1) } ?? (by > 0 ? 0 : bots.count - 1)
    if next != now { open(bots[next]) }
  }

  /// A new talk with the open bot, in the space of the one that is open.
  public func newTalk() {
    guard case .thread(let id)? = spot, let thread = roster?.threads[id]?.thread,
      let bot = roster?.entry(thread.bot)?.bot
    else { return }
    start(bot, in: thread.space)
  }

  func start(_ bot: BotRecord, in space: Slug) {
    guard !isSigning, let roster else { return }
    Task {
      do { go(.thread(try await roster.newThread(with: bot, in: space))) } catch {
        stage?.problem = Words.problem(error)
      }
    }
  }
}

/// How the width of the window is shared. The talk keeps its smallest width: first the sidebar gives way, then the
/// panel gets narrower, down to the least that its content can be laid out for. A window too narrow for both, as with
/// very large letters, shows the panel in the place of the talk until it is closed.
struct DeskPlan: Equatable {
  struct Panel {
    let width: CGFloat
    let least: CGFloat
  }

  let isDocked: Bool
  let panel: CGFloat
  let coversTalk: Bool

  init(width: CGFloat, wantsSidebar: Bool, panel wanted: Panel?, main: CGFloat) {
    let edge = wanted == nil ? 0 : Space.s
    let room = width - main - edge
    isDocked = wantsSidebar && room - (wanted?.width ?? 0) >= Size.sidebar
    guard let wanted else {
      panel = 0
      coversTalk = false
      return
    }
    coversTalk = width > 0 && room < wanted.least
    panel =
      coversTalk
      ? width : max(wanted.least, min(wanted.width, isDocked ? room - Size.sidebar : room))
  }
}
