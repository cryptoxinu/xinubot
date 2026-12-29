import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The one table of the Mac's keys, and what a key does or why it does nothing.
@MainActor @Suite final class KeyMapTests {
  private var held: [AnyObject] = []

  private func desk() async throws -> (desk: Desk, demo: Demo, workspace: Workspace) {
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("mac.work"))
    let desk = Desk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations + demo.screens))
    let roster = RosterModel(workspace: workspace)
    (desk.stage, desk.roster, desk.width) = (stage, roster, 1280)
    let watching = Task { await roster.follow() }
    try await eventually("the bots are there") { roster.isLoaded }
    watching.cancel()
    held = [stage, roster, demo]
    return (desk, demo, workspace)
  }

  @Test func noKeyMeansTwoThings() {
    let bots = (0..<MacCommand.mostBots).map(MacCommand.bot)
    let menus = MacCommand.allCases.compactMap(\.key) + bots
    #expect(Set(menus).count == menus.count)
    // In the panel the first nine choices have a number too.
    let quick = QuickKey.allCases.map(\.key) + bots
    #expect(Set(quick).count == quick.count)
  }

  @Test func everyCommandStandsInOneMenuAndIsNamed() {
    let all = MacCommand.Menu.allCases.flatMap(\.commands)
    #expect(all.count == MacCommand.allCases.count && Set(all).count == all.count)
    let names = all.map { String(localized: $0.title) }
    #expect(Set(names).count == names.count && !names.contains(""))
  }

  @Test func keysAreWrittenAsTheMenusWriteThem() {
    #expect(MacCommand.newBot.key?.words == "⇧⌘N")
    #expect(MacCommand.nextBot.key?.words == "⌥⌘↓")
    #expect(HotKey.standard.words == "⌃⌥Space")
  }

  @Test func aLockedAppSaysWhyAndNamesNobody() {
    let desk = Desk()
    for command in MacCommand.allCases {
      #expect((desk.reason(against: command) != nil) == command.needsOpenApp, "\(command)")
    }
    desk.isSigning = true
    for command in MacCommand.allCases {
      #expect((desk.reason(against: command) != nil) == command.needsOpenApp, "\(command)")
    }
  }

  @Test func aCommandThatCannotRunSaysWhy() async throws {
    let (desk, _, _) = try await desk()
    desk.open("mara")
    for command in [MacCommand.newTalk, .find, .write, .newWindow, .pause, .inbox, .goTo] {
      #expect(desk.reason(against: command) == nil, "\(command)")
    }
    #expect(desk.reason(against: .notNow) != nil, "a no is given in the inbox alone")
    #expect(desk.reason(against: .findNext) != nil)
    desk.go(.inbox)
    #expect(desk.reason(against: .find) != nil && desk.reason(against: .newTalk) != nil)
    #expect(desk.ownWindow == .inbox)
  }

  /// The key asks, and only the answer to that sends the no.
  @Test func notNowIsAskedOnceMoreAndIsNeverAYes() async throws {
    let (desk, demo, _) = try await desk()
    desk.go(.inbox)
    let (card, action) = try #require(desk.toPutOff)
    #expect(action.isUnsigned && action.putsAway && !action.ends)
    desk.askToPutOff()
    #expect(desk.asks == .notNow(card))
    #expect(await demo.daemon.cards.first { $0.id == card.id }?.state == .open)
    desk.rest()
    #expect(desk.asks == nil && desk.toPutOff == nil)
  }

  @Test func nothingIsAskedBehindADecisionToSign() async throws {
    let (desk, _, _) = try await desk()
    desk.go(.inbox)
    desk.isSigning = true
    desk.askToPutOff()
    desk.askToPause()
    desk.findInTalk()
    desk.toggleUnread()
    #expect(desk.asks == nil && !desk.find.isOpen && !desk.unreadOnly)
  }

  @Test func aWindowIsKeptAsAnIdAndNothingElse() {
    for window in [OwnWindow.inbox, .thread("thr_1")] {
      #expect(OwnWindow(id: window.id) == window)
    }
    #expect(OwnWindow(id: "thread:") == nil && OwnWindow(id: "view:1") == nil)
  }

  // MARK: Find and Go to

  @Test func findGoesFromTheNewestMessageUpAndAroundAgain() async throws {
    let (desk, _, workspace) = try await desk()
    desk.open("mara")
    guard case .thread(let talk)? = desk.spot else {
      Issue.record("No talk is open")
      return
    }
    let all = try await workspace.store.thread(talk, limit: .max).all
    let find = desk.find
    desk.findInTalk()
    #expect(find.isOpen)
    find.words = "  BASKET "
    await find.look(in: talk, of: workspace)
    let last = try #require(
      all.last { MarkedText.words(of: $0.blocks).localizedStandardContains("basket") })
    #expect(find.hit?.row == TimelineRow.message(last).id && find.at == 0)
    let before = try #require(find.hit)
    find.next()
    #expect(find.hit != before, "each step moves the talk, also when there is one hit")
    find.words = "no such words"
    await find.look(in: talk, of: workspace)
    #expect(find.hits.isEmpty && find.hit == nil && find.looked == "no such words")
    desk.go(.inbox)
    #expect(
      !find.isOpen && find.words.isEmpty, "the words of one talk are not looked for in another")
  }

  /// Each window looks through its own talk. The key goes to the one that has the keyboard, also without the main one.
  @Test func aWindowOfItsOwnHasItsOwnFind() async throws {
    let (desk, _, _) = try await desk()
    desk.open("mara")
    let talk = try #require(desk.ownWindow)
    let own = try #require(desk.find(in: talk))
    #expect(own !== desk.find && desk.find(in: talk) === own && desk.find(in: .inbox) == nil)
    desk.cameToFront(talk)
    desk.findInTalk()
    #expect(own.isOpen && !desk.find.isOpen)
    own.words = "basket"
    desk.go(.inbox)
    #expect(own.words == "basket", "the main window goes elsewhere")
    #expect(desk.reason(against: .find) == nil && desk.reason(against: .findNext) == nil)
    desk.cameToFront(.inbox)
    desk.leftFront(talk)
    #expect(desk.isOwnInFront, "the one before lets go later than the next one comes")
    #expect(desk.reason(against: .find) != nil)
    desk.leftFront(.inbox)
    desk.open("mara")
    desk.findInTalk()
    #expect(desk.find.isOpen)
    desk.cameToFront(talk)
    desk.rest()
    #expect(!desk.isOwnInFront && desk.find(in: talk) !== own, "no words stay behind the lock")
  }

  /// Stop is for the window that has the keyboard. What works elsewhere goes on.
  @Test func stopReachesOnlyTheTalkInFront() async throws {
    let (desk, demo, _) = try await desk()
    let roster = try #require(desk.roster)
    let watching = Task { await roster.follow() }
    defer { watching.cancel() }
    desk.open("poppy")
    let quiet = try #require(desk.ownWindow)
    desk.open("mara")
    let busy = try #require(desk.ownWindow)
    guard case .thread(let talk) = busy, case .thread(let other) = quiet else {
      Issue.record("No talk is open")
      return
    }
    await demo.daemon.stopRuns(in: other)
    await demo.daemon.turn { $0.run("run_busy", .running, in: talk) }
    try await eventually("one works and the other does not") {
      roster.threads[talk]?.run?.id == "run_busy" && desk.runToStop?.run == "run_busy"
        && roster.threads[other]?.run?.isActive != true
    }
    #expect(desk.reason(against: .stop) == nil)

    for front in [quiet, .inbox] {
      desk.cameToFront(front)
      #expect(desk.runToStop == nil && desk.reason(against: .stop) != nil, "\(front)")
      desk.leftFront(front)
    }
    desk.cameToFront(kept: "vw_boats")
    #expect(desk.runToStop == nil && desk.reason(against: .stop) != nil, "a kept view has no talk")
    desk.leftFront(kept: "vw_boats")
    #expect(desk.runToStop?.thread == talk)

    // The other way round: the main window is elsewhere, and the talk in front works.
    desk.go(.inbox)
    #expect(desk.runToStop == nil)
    desk.cameToFront(busy)
    #expect(desk.runToStop?.thread == talk && desk.reason(against: .stop) == nil)
  }

  // MARK: The menu bar

  @Test func thePanelIsSureOfNothingOnlyWhileTheMacIsHeard() async throws {
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("quiet"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations + demo.screens))
    let around = OpenAround(workspace: workspace, stage: stage)
    let watching = Task { await around.follow { _ in } }
    defer { watching.cancel() }
    try await eventually("the bots are there") {
      around.roster.isLoaded && workspace.link == .live
    }
    #expect(MenuPanel.isSureOfNothing(around))
    await demo.daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the Mac is away") { !workspace.link.isLive }
    #expect(!MenuPanel.isSureOfNothing(around) && LinkWords(workspace) != nil)
  }

  @Test func goToFindsTalksAndPages() async throws {
    let (desk, _, _) = try await desk()
    let roster = try #require(desk.roster)
    func found(_ words: String) -> [GoPlace] {
      GoPlace.found(words, in: roster, hasRooms: false, hasScreen: desk.hasScreen)
    }
    #expect(found("  ").isEmpty)
    let talk = try #require(found("grocer").first)
    #expect(talk.title == "Groceries" && talk.bot?.slug == "mara")
    #expect(found("needs").contains { $0.spot == .inbox })
    #expect(!found("rooms").contains { $0.spot == .page(.rooms) })
    let pages = GoPlace.screens(hasRooms: true) { _ in true }
    #expect(Set(pages.map(\.id)).count == pages.count)
  }
}
