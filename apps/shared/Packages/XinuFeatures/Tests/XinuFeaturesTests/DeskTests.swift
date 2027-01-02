import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuRooms
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The width of the Mac's window: the talk first, then the panel, then the sidebar.
@Suite struct DeskPlanTests {
  private let panel = DeskPlan.Panel(width: 600, least: 520)

  @Test func theSidebarStaysAsLongAsTheTalkHasRoom() {
    let talk = Size.Mac.chat
    #expect(DeskPlan(width: 280 + talk, wantsSidebar: true, panel: nil, main: talk).isDocked)
    #expect(!DeskPlan(width: 279 + talk, wantsSidebar: true, panel: nil, main: talk).isDocked)
    #expect(!DeskPlan(width: 1920, wantsSidebar: false, panel: nil, main: talk).isDocked)
  }

  @Test func theSidebarGivesWayBeforeThePanelDoes() {
    let talk = Size.Mac.chat
    let whole = Size.sidebar + talk + Space.s + panel.width
    let wide = DeskPlan(width: whole, wantsSidebar: true, panel: panel, main: talk)
    #expect(wide.isDocked && wide.panel == 600)
    let narrower = DeskPlan(width: whole - 1, wantsSidebar: true, panel: panel, main: talk)
    #expect(!narrower.isDocked && narrower.panel == 600)
  }

  /// Pages that bots compose are laid out for 520, so nothing is ever put into less.
  @Test func thePanelNeverGetsLessThanItsContentNeeds() {
    let talk = Size.Mac.chat
    for width in stride(from: CGFloat(900), through: 1920, by: 7) {
      let plan = DeskPlan(width: width, wantsSidebar: true, panel: panel, main: talk)
      #expect(plan.panel >= 520 && plan.panel <= 600)
      let left = width - plan.panel - Space.s - (plan.isDocked ? Size.sidebar : 0)
      #expect(left >= talk, "at \(width) the talk has \(left)")
      #expect(!plan.coversTalk)
    }
  }

  @Test func aWindowTooNarrowForBothShowsThePanelAlone() {
    let talk = Size.Mac.chat
    let least = talk + Space.s + panel.least
    #expect(!DeskPlan(width: least, wantsSidebar: true, panel: panel, main: talk).coversTalk)
    let small = DeskPlan(width: least - 1, wantsSidebar: true, panel: panel, main: talk)
    #expect(small.coversTalk && !small.isDocked && small.panel == least - 1)
    #expect(!DeskPlan(width: 400, wantsSidebar: true, panel: nil, main: talk).coversTalk)
    #expect(!DeskPlan(width: 0, wantsSidebar: true, panel: panel, main: talk).coversTalk)
  }
}

@MainActor @Suite final class DeskTests {
  /// A desk does not keep these alive; in the app the window does.
  private var held: [AnyObject] = []

  private enum Beside: Surface {
    static let id = "beside"
    static let place = SurfacePlace.beside()
    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
      EmptyView()
    }
  }

  /// The window without its views: the bots are there and the first talk is open.
  private func desk() async throws -> Desk {
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("mac.work"))
    let desk = Desk()
    let stage = Stage(
      host: workspace, catalog: Catalog(registrations + demo.screens + [.surface(Beside.self)]))
    let roster = RosterModel(workspace: workspace)
    desk.stage = stage
    desk.roster = roster
    desk.width = 1280
    let watching = Task { await roster.follow() }
    try await eventually("the bots are there") { roster.isLoaded }
    watching.cancel()
    desk.open("poppy")
    held = [stage, demo]
    return desk
  }

  @Test func aPanelBelongsToItsTalk() async throws {
    let desk = try await desk()
    #expect(desk.isInTalk)
    desk.togglePanel(Desk.computer)
    #expect(desk.panel?.surface == Desk.computer)
    desk.fill(true)
    #expect(desk.isTakenOver)
    desk.closePanel()
    #expect(!desk.isFull && desk.panel != nil, "first it goes back beside the talk")
    desk.open("mara")
    #expect(desk.panel == nil)
  }

  /// A notice can open it before the bots are there. Then nothing is in the middle that it could lie beside.
  @Test func aComputerHasAPlaceOfItsOwnUntilATalkIsOpen() async throws {
    let route = ComputerSurface.route("cmp_browser_personal")
    let desk = try await desk()
    desk.go(to: .surface(route))
    #expect(desk.panel == route && desk.isInTalk)
    desk.closePanel()
    desk.spot = nil
    desk.go(to: .surface(route))
    #expect(desk.panel == nil && desk.spot == .page(.surface(route)))
    desk.open("poppy")
    desk.togglePanel(ComputerSurface.id, route.parameters)
    #expect(desk.panel?.parameters["id"] == "cmp_browser_personal")
  }

  /// Behind the lock the menus name no bot and lead nowhere. The way back leads to the same place, and another pairing
  /// begins at its own.
  @Test func theDeskKeepsItsPlaceBehindTheLock() async throws {
    let desk = try await desk()
    desk.open("mara")
    let talk = desk.spot
    desk.togglePanel(Desk.computer)
    #expect(desk.isReady && !desk.stops.isEmpty)
    desk.rest()
    #expect(!desk.isReady && desk.stops.isEmpty && desk.bot == nil && desk.needsCount == 0)
    #expect(desk.spot == talk && desk.panel?.surface == Desk.computer)
    desk.forget()
    #expect(desk.spot == nil && desk.isPlain && desk.isAsOpened)
  }

  /// A card that was opened whole lies beside the talk. A link for it names the talk, which comes first.
  @Test func aCardOpensBesideItsTalk() async throws {
    let desk = try await desk()
    let talk = desk.spot
    desk.togglePanel(Desk.computer)
    desk.fill(true)
    desk.open(card: "crd_1", in: nil)
    #expect(desk.spot == talk && desk.panel?.surface == Stage.cardSurface)
    #expect(desk.panel?.parameters == ["id": "crd_1"] && !desk.isFull)
    #expect(desk.plan(for: Size.Mac.chat).panel == Size.panelWide)
    desk.rest()
    #expect(desk.panel?.parameters["id"] == "crd_1", "it is there again after the lock")
    desk.open(card: "crd_2", in: "thr_other")
    #expect(desk.spot == .thread("thr_other"))
    #expect(desk.panel?.parameters == ["id": "crd_2", "thread": "thr_other"])
    desk.isSigning = true
    desk.open(card: "crd_3", in: "thr_third")
    #expect(desk.spot == .thread("thr_other") && desk.panel?.parameters["id"] == "crd_2")
  }

  /// Where a talk was read is kept behind the lock, and no pairing learns it from the one before.
  @Test func whereATalkWasReadIsKeptUntilThePairingEnds() async throws {
    let desk = try await desk()
    let place = ReadingPlace(row: "msg_1", top: -40, reach: 9)
    desk.reading["thr_1"] = place
    desk.open("mara")
    desk.rest()
    #expect(desk.reading == ["thr_1": place])
    desk.forget()
    #expect(desk.reading.isEmpty)
  }

  /// The first row that reaches into the window, however far above it that one begins.
  @Test func thePlaceInATalkIsItsFirstRowInView() {
    let items = (1...4).map { TimelineItem(row: .moment($0), space: 0) }
    let rows = RowsInView(StillTalk())
    #expect(rows.place(in: items) == nil)
    rows.spans = [
      items[0].id: .init(top: -900, bottom: -700), items[1].id: .init(top: -700, bottom: 200),
      items[2].id: .init(top: 200, bottom: 300),
    ]
    #expect(rows.place(in: items) == ReadingPlace(row: items[1].id, top: -700, reach: 3))
  }

  @Test func aScreenSaysItselfWhereItLies() async throws {
    let desk = try await desk()
    #expect(desk.take(SurfaceRoute(surface: "beside", parameters: [:])))
    #expect(desk.panel?.surface == "beside")
    #expect(desk.plan(for: Size.Mac.chat).panel == Size.panelWide)
    #expect(desk.take(SurfaceRoute(surface: Desk.vault, parameters: [:])))
    #expect(desk.panel == nil)
    #expect(!desk.take(SurfaceRoute(surface: "nobody", parameters: [:])))
  }

  /// "Connections" on the page "You" has no place of its own, so it is a page there, with its way back.
  @Test func aPageOfAnotherLaneLeadsBack() async throws {
    let desk = try await desk()
    desk.goToSettings()
    let route = SurfaceRoute(surface: ConnectionsSurface.id)
    desk.go(to: .surface(route))
    #expect(desk.spot == .page(.surface(route)))
    #expect(desk.isInSettings && desk.canGoBack)
    desk.back()
    #expect(desk.spot == .page(.you))
    desk.go(to: .surface(SurfaceRoute(surface: "beside")))
    #expect(desk.panel?.surface == "beside" && desk.spot == .page(.you))
  }

  /// The page about updates is one page, whether "You" leads there or a banner over the talk.
  @Test func updatesArePartOfTheSettings() async throws {
    let desk = try await desk()
    let talk = desk.spot
    #expect(desk.take(SurfaceRoute(surface: UpdateSurface.id)))
    #expect(desk.spot == .page(.update) && desk.isInSettings && desk.canGoBack)
    desk.back()
    #expect(desk.spot == talk)
    desk.go(to: .update)
    #expect(desk.spot == .page(.update))
  }

  /// The pages behind "Your bots’ Mac" lie three deep, and each leads to the one before it.
  @Test func everyPageLeadsBackToTheOneBeforeIt() async throws {
    let desk = try await desk()
    let talk = desk.spot
    let way: [XinuFeatures.Place] = [.you, .mac, .connection, .ownRelay]
    for place in way { desk.go(to: place) }
    #expect(desk.isInSettings)
    for place in way.reversed() {
      #expect(desk.spot == .page(place) && desk.canGoBack)
      desk.back()
    }
    #expect(desk.spot == talk && !desk.canGoBack)
    // Whoever goes to a page again that is on the way back does not make the way longer.
    for place in way + [.you] { desk.go(to: place) }
    desk.back()
    #expect(desk.spot == talk)
  }

  /// The host may answer late. Only the page that asked gives its place away, and it closes itself once.
  @Test func aLatePageMovesNobody() async throws {
    let desk = try await desk()
    let talk = desk.spot
    desk.goToSettings()
    desk.go(to: .newBot)
    #expect(!desk.isInSettings)
    desk.go(to: .mac)
    desk.replace(.newBot, with: .bot("poppy"))
    desk.leave(.newBot)
    #expect(desk.spot == .page(.mac))
    desk.back()
    #expect(desk.spot == .page(.newBot))
    desk.replace(.newBot, with: .bot("poppy"))
    #expect(desk.spot == .page(.bot("poppy")))
    // Not to the page whose place it took.
    desk.back()
    #expect(desk.spot == .page(.you))
    desk.go(to: .memory("poppy"))
    #expect(!desk.isInSettings && desk.bot == "poppy")
    desk.leave(.memory("poppy"))
    desk.leave(.you)
    #expect(desk.spot == talk)
  }

  /// What a bot may do belongs to the bot when it was opened there, and to the settings when it is about all.
  @Test func aPageOfABotIsNoPartOfTheSettings() async throws {
    let desk = try await desk()
    desk.go(to: .access("poppy"))
    #expect(!desk.isInSettings && desk.bot == "poppy")
    desk.go(to: .access(nil))
    #expect(desk.isInSettings && desk.bot == nil)
    desk.go(to: .card("crd_1"))
    #expect(!desk.isInSettings && desk.canGoBack)
  }

  /// "Set up" may open by itself only as long as the owner has not gone anywhere.
  @Test func theWindowKnowsWhetherTheOwnerWentSomewhere() async throws {
    let desk = try await desk()
    #expect(!desk.isAsOpened)
    desk.openByItself(try #require(desk.roster?.entry("mara")))
    #expect(desk.isAsOpened && desk.bot == "mara")
    desk.go(.inbox)
    #expect(!desk.isAsOpened)
  }

  /// The sidebar leads to the rooms and away from them, and does so only where the server has a part for the house.
  @Test func theRoomsStandBesideTheTalks() async throws {
    let desk = try await desk()
    #expect(!desk.hasRooms)
    desk.go(to: .rooms)
    #expect(desk.spot == .page(.rooms) && !desk.canGoBack && !desk.isInSettings)
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("mac.many"))
    let rooms = RoomsModel(host: workspace)
    desk.rooms = rooms
    held.append(demo)
    let watching = Task { await rooms.follow() }
    desk.addDevice()
    #expect(!rooms.isAdding, "nothing is known of a house yet")
    try await eventually("the house has answered") { desk.hasRooms }
    watching.cancel()
    desk.go(.inbox)
    desk.isSigning = true
    desk.addDevice()
    #expect(!rooms.isAdding && desk.spot == .inbox)
    desk.isSigning = false
    desk.addDevice()
    #expect(rooms.isAdding && desk.spot == .page(.rooms))
  }

  @Test func nothingMovesWhileADecisionIsOpen() async throws {
    let desk = try await desk()
    desk.togglePanel(Desk.computer)
    let (spot, panel) = (desk.spot, desk.panel)
    desk.isSigning = true
    desk.go(.inbox)
    desk.open("mara")
    desk.step(1)
    desk.newTalk()
    desk.closePanel()
    desk.fill(true)
    desk.toggleSidebar()
    desk.search()
    #expect(desk.spot == spot && desk.panel == panel)
    #expect(!desk.isFull && desk.wantsSidebar && !desk.isSearching)
  }

  /// What something lies over gets no key, and VoiceOver passes over it.
  @Test func whatIsCoveredIsOutOfReach() async throws {
    let desk = try await desk()
    desk.width = 1280
    desk.togglePanel(Desk.computer)
    #expect(!desk.isTalkBehind && !desk.isSidebarBehind, "it stands beside the talk")
    desk.width = 600
    #expect(desk.isTalkBehind && !desk.isSidebarBehind, "it needs the room of the talk")
    desk.width = 1280
    desk.fill(true)
    #expect(desk.isTalkBehind && desk.isSidebarBehind, "the computer covers the window")
    desk.closePanel()
    desk.closePanel()
    #expect(!desk.isTalkBehind && !desk.isSidebarBehind)
    desk.isSigning = true
    #expect(desk.isTalkBehind && desk.isSidebarBehind)
  }

  @Test func theArrowsWalkThroughTheBotsAndStopAtTheEnds() async throws {
    let desk = try await desk()
    desk.step(-1)
    #expect(desk.bot == desk.stops.first?.id)
    desk.step(1)
    #expect(desk.bot == desk.stops[1].id)
    for _ in desk.stops { desk.step(1) }
    #expect(desk.bot == desk.stops.last?.id)
  }

  @Test func botStepsUseTheCurrentLibraryPickerSelection() async throws {
    let desk = try await desk()
    let bots = desk.stops.map(\.id)
    try #require(bots.count >= 3)
    let middle = bots[1]
    for direction in [-1, 1] {
      desk.go(to: .library(middle))
      #expect(desk.bot == middle && !desk.isInSettings)
      desk.step(direction)
      #expect(desk.bot == bots[1 + direction])
    }
    desk.go(to: .library(nil))
    let selection = try #require(desk.library)
    selection.scope = .bot(middle)
    #expect(desk.bot == middle && !desk.isInSettings)
    selection.scope = .space("work")
    #expect(desk.bot == nil && desk.isInSettings)
    selection.scope = .bot(middle)
    desk.step(1)
    #expect(desk.bot == bots[2])
    desk.go(to: .library(middle))
    desk.forget()
    #expect(desk.library == nil && desk.bot == nil)
  }

  @Test func aNarrowWindowShowsTheListOrItsItem() async throws {
    let desk = try await desk()
    #expect(desk.take(SurfaceRoute(surface: Desk.vault, parameters: [:])))
    let list = desk.spot
    desk.openItem()
    #expect(!desk.canGoBack, "both have room, so there is nothing to go back to")
    desk.width = Size.list + Size.Mac.item - 1
    #expect(desk.isOneAtATime && desk.canGoBack)
    desk.back()
    #expect(!desk.showsItem && !desk.canGoBack && desk.spot == list)
    desk.back()
    #expect(desk.isInTalk)
  }

  @Test func aSmallWindowLaysTheSidebarOverTheTalk() async throws {
    let desk = try await desk()
    desk.width = 900
    desk.togglePanel(Desk.computer)
    #expect(!desk.plan(for: Size.Mac.chat).isDocked)
    desk.toggleSidebar()
    #expect(desk.sidebarFloats)
    desk.open("mara")
    #expect(!desk.sidebarFloats)
  }
}

/// Rule 30 of L35: an app stands open all day, and what moves in it is for somebody who looks.
@MainActor @Suite struct RestTests {
  @Test func theBotsHoldStillWhileNobodyIsThere() async throws {
    let session = TestSession()
    let demo = try await Demo(.scene("one"), session: session, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    let roster = RosterModel(workspace: workspace)
    let following = Task { await roster.follow() }
    defer { following.cancel() }
    try await eventually("the list") { !roster.threads.isEmpty && !roster.isAtWork }
    #expect(!WorkspaceView.isAtRest(workspace, roster), "the owner has just come")
    session.send(.behind)
    try await eventually("they went to another app") { WorkspaceView.isAtRest(workspace, roster) }

    let talk = try #require(roster.threads.keys.first)
    await demo.daemon.run(Samples.run, .running, in: talk)
    try await eventually("a bot that works moves all the same") {
      !WorkspaceView.isAtRest(workspace, roster)
    }
    await demo.daemon.run(Samples.run, .needsOwner, needs: .approval, in: talk)
    try await eventually("one that waits can wait for days") {
      WorkspaceView.isAtRest(workspace, roster)
    }
    session.send(.input)
    try await eventually("a touch") { !WorkspaceView.isAtRest(workspace, roster) }

    await demo.daemon.run(Samples.run, .running, in: talk)
    try await eventually("it works again") { roster.isAtWork }
    session.send(.hidden)
    try await eventually("nobody can see it") { WorkspaceView.isAtRest(workspace, roster) }
  }
}

@MainActor @Suite struct MacWordsTests {
  @Test func aComparisonIsCopiedAsATable() {
    let comparison = Comparison(
      task: "Trip search", line: "", pick: "Fly", reason: "Cheaper",
      groups: [
        .init(
          "Flights",
          [
            Offer(
              "Larkwing", source: "larkwing.example", price: "1", fees: "2", total: "3",
              seen: "9:52"),
            Offer(
              "Kestrel", source: "kestrel.example", seen: "9:53", notChecked: "did not load"),
          ])
      ])
    #expect(
      comparison.asText == """
        Fly
        Cheaper

        Flights\tSource\tPrice\tFees\tTotal\tSeen
        Larkwing\tlarkwing.example\t1\t2\t3\t9:52
        Kestrel\tkestrel.example\t\t\tdid not load\t9:53
        """)
  }
}
