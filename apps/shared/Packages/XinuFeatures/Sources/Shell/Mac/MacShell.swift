import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuRooms
import XinuSync

/// The window of the Mac: the bots at the left, one place in the middle, and at most one panel beside it.
struct MacShell: View {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  let rooms: RoomsModel
  let desk: Desk
  /// Where a link or a notice leads.
  @Binding var jump: Place?
  @State private var hasOffered = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let plan = desk.plan(for: desk.smallestMain)
    HStack(spacing: 0) {
      if plan.isDocked {
        sidebar.frame(width: Size.sidebar).accessibilitySortPriority(2)
          .transition(.move(edge: .leading))
      }
      ZStack(alignment: .topLeading) {
        middle
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          // By itself the system may draw a hard edge, which is taller than our header and cuts what stands below it.
          .scrollEdgeEffectStyle(.soft, for: .top)
          .environment(\.headerLead, leadWidth(isDocked: plan.isDocked))
          .landmark(desk.isInTalk ? "Talk" : "Page")
          .outOfReach(desk.isTalkBehind)
        // Read before the talk. Inside of it the system puts it behind the field to write in, whatever its rank.
        lead(isDocked: plan.isDocked).partsTogether().accessibilitySortPriority(1)
          .outOfReach(desk.isTalkBehind)
      }
      // On the page of the rooms and beside a card in a talk.
      .opensUnderTile(rooms)
      if desk.panel != nil, !desk.isFull, !plan.coversTalk {
        Color.clear.frame(width: plan.panel + Space.s)
      }
    }
    .overlay(alignment: .trailing) {
      if let panel = desk.panel { side(panel, plan) }
    }
    .overlay(alignment: .leading) {
      // It is read before what it lies over.
      if !plan.isDocked, desk.sidebarFloats, !desk.isTakenOver {
        floating.accessibilitySortPriority(2)
      }
    }
    .overlay { signing(plan) }
    .animation(Motion.unless(reduceMotion, Motion.sheet), value: desk.panel)
    .animation(Motion.unless(reduceMotion, Motion.settle), value: plan.isDocked)
    .animation(Motion.unless(reduceMotion, Motion.settle), value: desk.sidebarFloats)
    .animation(Motion.unless(reduceMotion, Motion.settle), value: desk.isFull)
    .animation(Motion.unless(reduceMotion, Motion.settle), value: desk.showsItem)
    .animation(Motion.unless(reduceMotion, Motion.sheet), value: stage.signing?.id)
    .background(Tint.canvas)
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { desk.width = $0 }
    .ignoresSafeArea()
    .environment(desk)
    .task {
      desk.roster = roster
      desk.rooms = rooms
      // Back from the lock, the keyboard is where it was.
      if desk.isInTalk { desk.write() }
    }
    .onChange(of: stage.surface, initial: true) { _, route in
      if let route, desk.take(route) { stage.surface = nil }
    }
    .onChange(of: stage.signing?.id, initial: true) { _, id in
      desk.isSigning = id != nil
      openCard()
    }
    // Nobody saw what they typed behind a panel. With the talk comes its keyboard.
    .onChange(of: desk.isTalkBehind) { _, isBehind in
      if !isBehind, desk.isInTalk { desk.write() }
    }
    .onChange(of: stage.opened, initial: true) { openCard() }
    .onChange(of: stage.talk, initial: true) { _, talk in
      guard let talk else { return }
      stage.talk = nil
      desk.go(to: .thread(talk))
    }
    .onChange(of: stage.page, initial: true) { _, card in
      guard let card else { return }
      stage.page = nil
      desk.go(to: .card(card))
    }
    .onChange(of: stage.pageView, initial: true) { _, view in
      guard let view else { return }
      stage.pageView = nil
      desk.go(to: .view(view))
    }
    .onChange(of: stage.pageSurface, initial: true) { _, route in
      guard let route else { return }
      stage.pageSurface = nil
      stage.open(nil)
      desk.go(to: route.surface == Stage.folderSurface ? .folder : .surface(route))
    }
    .onChange(of: stage.rule, initial: true) { _, rule in
      guard let rule else { return }
      stage.rule = nil
      // The card or the sheet that it was asked from is over.
      stage.open(nil)
      desk.isSigning = stage.signing != nil
      desk.go(to: .rule(rule))
    }
    .onChange(of: jump, initial: true) {
      guard let place = jump else { return }
      jump = nil
      // Whoever follows a link has put the signature away.
      desk.isSigning = stage.signing != nil
      desk.go(to: place)
    }
    .onChange(of: firstWithTalk?.id, initial: true) { openFirst() }
    .onChange(of: roster.setUp.isUnfinished, initial: true) { openSetUp() }
    .onEscape { leave() }
    .modifier(MacAsks(desk: desk, stage: stage, workspace: workspace))
  }

  private var firstWithTalk: RosterModel.Entry? {
    (roster.pinned + roster.others).first { $0.toOpen != nil }
  }

  /// The window opens on the talk that is on top of the list. On a new device the bots come after an empty first load.
  private func openFirst() {
    guard desk.spot == nil, let first = firstWithTalk else { return }
    desk.roster = roster
    desk.openByItself(first)
  }

  /// After the pairing, and at each opening until a bot answered once. It never takes the place of what the owner opened.
  private func openSetUp() {
    guard roster.setUp.isUnfinished, !hasOffered, desk.isAsOpened else { return }
    hasOffered = true
    desk.go(to: .setUp)
  }

  /// While something is signed the card waits.
  private func openCard() {
    guard stage.signing == nil, let card = stage.opened else { return }
    let thread = stage.openedThread
    stage.open(nil)
    desk.isSigning = false
    desk.open(card: card, in: thread)
  }

  /// Escape: one thing at a time, the topmost first.
  func leave() {
    guard !desk.isSigning else { return }
    if rooms.opened != nil {
      rooms.opened = nil
      return
    }
    if desk.sidebarFloats || desk.isSearching {
      // The sidebar may have been hidden by a menu command or a change in window size.
      let isDocked = desk.plan(for: desk.smallestMain).isDocked
      let visible = !desk.isTakenOver && (isDocked ? desk.isSearching : desk.sidebarFloats)
      dismissSidebar()
      if visible { return }
    }
    if desk.panel != nil {
      desk.closePanel()
    } else if !desk.isInTalk {
      desk.back()
    }
  }

  private func dismissSidebar() {
    desk.sidebarFloats = false
    desk.isSearching = false
  }

  // MARK: The parts

  private var sidebar: some View {
    Sidebar(model: roster, stage: stage, desk: desk)
      .landmark("Bots")
      .outOfReach(desk.isSidebarBehind)
  }

  private var floating: some View {
    ZStack(alignment: .leading) {
      Color.clear.contentShape(.rect).onTapGesture { dismissSidebar() }
        .accessibilityHidden(true)
      sidebar.frame(width: Size.sidebar).floatingSidebar()
        .transition(.move(edge: .leading).combined(with: .opacity))
    }
  }

  @ViewBuilder private var middle: some View {
    switch desk.spot {
    case .thread(let id):
      ThreadScreen(
        id, bot: roster.face(of: id), state: roster.state(of: id),
        threads: roster.siblings(of: id), bots: roster.bots, stage: stage, workspace: workspace,
        isBlocked: roster.setUp.isBlocked, reading: desk.reading[id],
        openThread: { desk.go(.thread($0)) },
        go: { desk.go(to: $0) }
      ) {
        if let bot = roster.threads[id]?.thread.bot { desk.go(to: .bot(bot)) }
      }
      .id(id)
    case .inbox: page(.inbox)
    case .page(let place): page(place)
    case .screen(let route): surface(route)
    case nil: nothing
    }
  }

  private func page(_ place: Place) -> some View {
    PlaceView(
      place: place, workspace: workspace, stage: stage, roster: roster, rooms: rooms
    ) {
      desk.go(to: $0)
    } replace: {
      desk.replace(place, with: $0)
    } back: {
      desk.leave(place)
    }
    .id(place)
  }

  /// Stands in the header of whatever fills the middle, so it stays when that changes.
  private func lead(isDocked: Bool) -> some View {
    HStack(spacing: Space.tight) {
      RoundButton("Sidebar", "sidebar.left", id: "header.sidebar") { desk.toggleSidebar() }
      if desk.canGoBack {
        RoundButton("Back", "chevron.left", id: "header.back") { desk.back() }
          .transition(.opacity)
      }
    }
    .padding(.top, Size.Mac.headerTop)
    .padding(.leading, isDocked ? Space.m : Size.Mac.windowButtons)
  }

  /// What the header of a page leaves free for the buttons above.
  private func leadWidth(isDocked: Bool) -> CGFloat {
    let buttons: CGFloat = desk.canGoBack ? 2 : 1
    return buttons * (Size.header + Space.tight) + (isDocked ? 0 : Size.Mac.windowButtons - Space.m)
  }

  @ViewBuilder private var nothing: some View {
    if roster.isLoaded {
      NoBots(link: workspace.link)
    }
  }

  /// The sheet rises where the composer was, in the column of the talk. Everything else lies under the scrim, which takes
  /// every click; the composer lets go of the keyboard, and `Desk` and the menus do nothing until this is over.
  /// A talk that is too narrow for the sheet does not squeeze it: it then lies in the middle of the window.
  private func signing(_ plan: DeskPlan) -> some View {
    let left = plan.isDocked ? Size.sidebar : 0
    let right = desk.panel == nil || desk.isFull || plan.coversTalk ? 0 : plan.panel + Space.s
    let hasRoom = desk.width - left - right >= Size.macSheet + 2 * Space.l
    return ZStack(alignment: .bottom) {
      if let item = stage.signing {
        Tint.scrim.contentShape(.rect).transition(.opacity)
        SigningSheet(
          item, stage: stage, workspace: workspace, bots: roster.faces, close: stage.endSigning
        )
        .frame(maxWidth: Size.macSheet)
        .macSheet()
        .padding(.leading, hasRoom ? left : 0).padding(.trailing, hasRoom ? right : 0)
        .padding(Space.l)
        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
        .accessibilityAddTraits(.isModal)
        .id(item.id)
      }
    }
  }

  /// The panel, beside the talk or over the window. It is one view in both places, so that a live picture and the
  /// owner's hold on it go on when it grows. A computer covers everything. Anything else leaves the sidebar where it is.
  private func side(_ panel: SurfaceRoute, _ plan: DeskPlan) -> some View {
    let isBeside = !desk.isFull && !plan.coversTalk
    let edge = desk.isTakenOver ? 0 : Space.s
    let isOverPage = !isBeside && !desk.isTakenOver
    return beside(panel)
      .frame(width: isBeside ? plan.panel : nil)
      .frame(maxWidth: isBeside ? nil : .infinity, maxHeight: .infinity)
      .padding(.top, edge + (isOverPage && !plan.isDocked ? Size.Mac.buttonsRow : 0))
      .padding([.bottom, .trailing], edge).padding(.leading, isBeside ? 0 : edge)
      .background(isBeside ? Color.clear : Tint.canvas)
      .padding(.leading, isOverPage && plan.isDocked ? Size.sidebar : 0)
      .transition(isBeside ? .move(edge: .trailing) : .opacity)
  }

  @ViewBuilder private func beside(_ route: SurfaceRoute) -> some View {
    if route.surface == Stage.cardSurface {
      CardPanel(route: route, stage: stage, workspace: workspace, roster: roster)
        .opensUnderTile(rooms).id(route).landmark("Panel").outOfReach(desk.isSigning)
    } else {
      surface(route).landmark("Panel").outOfReach(desk.isSigning)
    }
  }

  private func surface(_ route: SurfaceRoute) -> some View {
    stage.screen(route).environment(\.botFaces, roster.faces).id(route)
      .accessibilityHidden(desk.isSigning)
  }
}
