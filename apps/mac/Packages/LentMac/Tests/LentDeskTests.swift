import Foundation
import MacCore
import Testing

@testable import LentMac

@Suite("lent.desk", .timeLimit(.minutes(1))) @MainActor struct LentDeskTests {
  private let lab = LentLab()
  private var desk: LentDesk { lab.desk }

  @Test func aProgramIsFoundByItsNameAndNoneThatHoldsPasswords() async throws {
    #expect(try await desk.program("lake notes") == notes)
    #expect(try await desk.program("DEV.example.notes") == notes)
    #expect(await fault { _ = try await desk.program("Passwords") } == .never)
    #expect(await fault { _ = try await desk.program("Nothing") } == .desk(.notFound))
  }

  @Test func itIsLentOnlyWhereMacOSAllowsItAndTheScreenIsOpen() async throws {
    lab.screen.maySee = false
    #expect(await fault { try await lab.lent() } == .desk(.permission))
    lab.screen.maySee = true
    // Without the watch nobody could take this Mac back by touching it.
    lab.input.allows = false
    #expect(await fault { try await lab.lent() } == .desk(.permission))
    lab.input.allows = true
    lab.screen.isLocked = true
    #expect(await fault { try await lab.lent() } == .locked)
    #expect(desk.loan == nil && !lab.screen.isAwake && !lab.input.isOn)
    lab.screen.isLocked = false
    lab.system.now.withLock { $0.canLaunch = false }
    #expect(await fault { try await lab.lent() } == .desk(.failed))
    #expect(desk.loan == nil && !lab.input.isOn)
  }

  @Test func theBotLooksAndPresses() async throws {
    try await lab.lent()
    #expect(lab.system.now.withLock { $0.launched } == [notes.id] && lab.screen.isAwake)
    let sight = try await desk.sight(1, 0)
    #expect(sight.app == notes)
    let aim = try await desk.act(1, 0, lab.click())
    #expect(aim?.element?.label == "Export")
    let middle = ScreenPoint(x: 140, y: 110)
    #expect(
      lab.input.steps == [
        .move(middle, holding: nil),
        .button(.left, isDown: true, middle), .button(.left, isDown: false, middle),
      ])
  }

  @Test func aChangedPictureAndAnExpiredPressTakeNoInput() async throws {
    try await lab.lent()
    let view = try await desk.sight(1, 0)
    let form = try await desk.confirmation(1, 0, sight: view.number, ref: nil, x: 200, y: 120)
    #expect(form.picture != nil && form.regionDigest != nil)
    var press = BotAct(
      target: .point(x: 200, y: 120), doing: .click(.left, count: 1), sight: view.number)
    press.approved = form
    press.regionDigest = form.regionDigest
    lab.screen.grey = 0.9
    #expect(await fault { _ = try await desk.act(1, 0, press) } == .desk(.conflict))
    #expect(lab.input.steps.isEmpty)
    var expired = lab.click()
    expired.until = 0
    #expect(await fault { _ = try await desk.act(1, 0, expired) } == .desk(.timeout))
    #expect(lab.input.steps.isEmpty)
  }

  @Test func theFormThatWasApprovedIsCheckedBeforeThePress() async throws {
    try await lab.lent()
    let sight = try await desk.sight(1, 0)
    var press = lab.click()
    press.approved = try await desk.confirmation(1, 0, sight: sight.number, ref: 0)
    #expect(press.approved?.number == sight.number)
    lab.system.now.withLock { $0.element.value = "Another report" }
    #expect(await fault { _ = try await desk.act(1, 0, press) } == .desk(.conflict))
    #expect(lab.input.steps.isEmpty)
    lab.system.now.withLock { $0.element.value = nil }
    _ = try await desk.act(1, 0, press)
    #expect(!lab.input.steps.isEmpty)
  }

  @Test func anotherThingInItsPlaceTakesNoPress() async throws {
    try await lab.lent()
    _ = try await desk.sight(1, 0)
    lab.system.now.withLock { $0.element.label = "Delete" }
    #expect(await fault { _ = try await desk.act(1, 0, lab.click()) } == .desk(.conflict))
    #expect(lab.input.steps.isEmpty)
  }

  // MARK: Whoever is here wins

  @Test func inTheMiddleOfAWordNotOneMoreLetterGoesIn() async throws {
    try await lab.lent()
    lab.input.comesAfter = 5
    let text = BotAct(target: nil, doing: .text("The whole report of the month", replaces: false))
    #expect(await fault { _ = try await desk.act(1, 0, text) } == .held)
    #expect(lab.input.typed == "The w")
    // The daemon hears it before the answer.
    #expect(lab.words == [.held(1, true)] && desk.isHeld)
    #expect(await fault { _ = try await desk.sight(1, 0) } == .held)
    #expect(await fault { _ = try await desk.act(1, 0, text) } == .held)
    #expect(await fault { try await desk.launch(1, 0, notes.id) } == .held)
    #expect(await fault { try await desk.touch(1, .text("x")) } == .held)
    #expect(lab.input.typed == "The w" && lab.input.steps.isEmpty)
    lab.input.comesAfter = nil
    desk.letGoOn()
    #expect(lab.words == [.held(1, true), .held(1, false)] && !desk.isHeld)
    _ = try await desk.act(1, 0, BotAct(target: nil, doing: .text("ok", replaces: false)))
    #expect(lab.input.typed == "The wok")
  }

  @Test func whatIsHeldDownGoesUpAtTheTouch() async throws {
    try await lab.lent()
    try await desk.touch(1, .key(code: "ShiftLeft", isDown: true))
    try await desk.touch(1, .pointer(phase: .down, x: 10, y: 10, button: .left))
    lab.input.comes()
    #expect(
      lab.input.steps.suffix(2) == [
        .modifier(Keys.shift, []), .button(.left, isDown: false, ScreenPoint(x: 10, y: 10)),
      ])
    lab.input.comes()
    #expect(lab.words == [.held(1, true)], "it is said once")
  }

  @Test func oneTapEndsItAndNothingGoesOn() async throws {
    try await lab.lent()
    desk.ends(.owner)
    #expect(lab.words == [.over(1, .owner)] && desk.loan == nil)
    #expect(!lab.screen.isAwake && !lab.input.isOn)
    #expect(await fault { _ = try await desk.sight(1, 0) } == .desk(.conflict))
    #expect(await fault { _ = try await desk.act(1, 0, lab.click()) } == .desk(.conflict))
    desk.ends(.owner)
    #expect(lab.words.count == 1)
  }

  @Test func aLockedScreenEndsIt() async throws {
    try await lab.lent(.screen)
    lab.screen.locks()
    #expect(lab.words == [.over(1, .locked)] && desk.loan == nil)
  }

  @Test func theBotGivesItBackWithoutAWord() async throws {
    try await lab.lent()
    desk.end(7)
    #expect(desk.loan != nil, "that was another loan")
    desk.end(1)
    #expect(desk.loan == nil && lab.words.isEmpty)
  }

  @Test func aNewLoanEndsTheOneBefore() async throws {
    try await lab.lent()
    try await desk.begin(LentLab.loan(2, .screen))
    #expect(await fault { _ = try await desk.sight(1, 0) } == .desk(.conflict))
    _ = try await desk.sight(2, 0)
  }

  // MARK: No more than was lent

  @Test func ofOneProgramNoOtherIsSeenOrUsed() async throws {
    try await lab.lent()
    #expect(try await desk.programs(1, 0) == [notes])
    #expect(await fault { try await desk.launch(1, 0, other.id) } == .never)
    // Another one came to the front: the lent one comes back before anything is read.
    lab.system.now.withLock { $0.front = other }
    #expect(try await desk.sight(1, 0).app == notes)
    // It lies above, so it would get the press.
    lab.places.over.withLock { $0 = other.id }
    #expect(await fault { _ = try await desk.act(1, 0, lab.click()) } == .never)
    lab.places.over.withLock { $0 = nil }
    // A search over everything has the keyboard, although the lent one is in front.
    lab.places.keyboard.withLock { $0 = "com.apple.Spotlight" }
    let text = BotAct(target: nil, doing: .text("terminal", replaces: false))
    #expect(await fault { _ = try await desk.act(1, 0, text) } == .never)
    #expect(await fault { try await desk.touch(1, .key(code: "Enter", isDown: true)) } == .never)
    #expect(
      lab.input.typed.isEmpty
        && !lab.input.steps.contains { if case .button = $0 { true } else { false } })
  }

  @Test func thePanelForSavingBelongsToTheProgramThatAsked() async throws {
    try await lab.lent()
    lab.places.keyboard.withLock { $0 = "com.apple.appkit.xpc.openAndSavePanelService" }
    _ = try await desk.act(1, 0, BotAct(target: nil, doing: .text("month", replaces: false)))
    #expect(lab.input.typed == "month")
  }

  @Test(arguments: ["com.apple.Passwords", "dev.example.HOST", "com.apple.UserNotificationCenter"])
  func onTheWholeScreenToo(_ id: String) async throws {
    try await lab.lent(.screen)
    _ = try await desk.sight(1, 0)
    lab.places.over.withLock { $0 = id }
    #expect(await fault { _ = try await desk.act(1, 0, lab.click()) } == .never)
    #expect(await fault { try await desk.launch(1, 0, id) } == .never)
  }
  @Test func aProgramWithPasswordsIsNotRead() async throws {
    try await lab.lent(.screen)
    #expect(try await desk.programs(1, 0) == [notes, other])
    lab.system.now.withLock { $0.front = passwords }
    #expect(await fault { _ = try await desk.sight(1, 0) } == .never)
    #expect(lab.system.now.withLock { $0.sights } == 0, "it is not even asked")
  }

  @Test func aPasswordIsTheOwnersToType() async throws {
    try await lab.lent()
    lab.system.now.withLock {
      $0.element = InsideElement(
        ref: 0, role: "AXTextField", label: "Password", states: [.secret], x: 0, y: 0, width: 50,
        height: 20)
    }
    let sight = try await desk.sight(1, 0)
    let field = BotAct.Target.element(
      .init(sight: sight.number, ref: 0, role: "AXTextField", label: "Password"))
    let text = BotAct(target: field, doing: .text("guess", replaces: false))
    #expect(await fault { _ = try await desk.act(1, 0, text) } == .desk(.secret))
    lab.system.now.withLock { $0.isSecret = true }
    let blind = BotAct(target: nil, doing: .text("guess", replaces: false))
    #expect(await fault { _ = try await desk.act(1, 0, blind) } == .desk(.secret))
    #expect(lab.input.typed.isEmpty)
    try await desk.touch(1, .text("theirs"))
    #expect(lab.input.typed == "theirs")
  }

  // MARK: The owner in the view

  @Test func whileTheOwnerHasItInTheViewTheBotStandsStill() async throws {
    try await lab.lent()
    try desk.freeze(1, 4, true)
    #expect(await fault { _ = try await desk.sight(1, 4) } == .desk(.conflict))
    try await desk.touch(1, .text("mine"))
    #expect(lab.input.typed == "mine")
    try desk.freeze(1, 5, false)
    #expect(await fault { _ = try await desk.sight(1, 4) } == .desk(.conflict), "it is older")
    _ = try await desk.sight(1, 5)
    #expect(await fault { try desk.freeze(1, 3, true) } == .desk(.conflict))
  }

  @Test func aPictureComesAtOnceAndAStillScreenSendsNoOther() async throws {
    try await lab.lent()
    let want = ScreenLook(number: 3, maxEdge: 640, fps: 10, kbps: 100_000)
    try desk.look(1, want)
    await lab.eventually { lab.pictures.count == 1 }
    #expect(lab.pictures[0].look == 3 && lab.pictures[0].app == notes.name)
    #expect(lab.pictures[0].data.prefix(3) == Data([0xff, 0xd8, 0xff]))
    let draws = lab.screen.draws.count
    await lab.eventually { lab.screen.draws.count > draws + 5 }
    #expect(lab.pictures.count == 1 && lab.screen.draws.allSatisfy { $0 == .program(notes) })
    lab.screen.grey = 0.9
    await lab.eventually { lab.pictures.count == 2 }
    // The same number again: one more, although nothing has changed.
    try desk.look(1, want)
    await lab.eventually { lab.pictures.count == 3 }
    desk.unlook(1, 3)
    lab.screen.grey = 0.5
    let after = lab.screen.draws.count
    try? await Task.sleep(for: .milliseconds(50))
    #expect(lab.screen.draws.count <= after + 1 && lab.pictures.count == 3)
  }

  @Test func whoCannotSeeItAnyMoreGivesItBack() async throws {
    try await lab.lent()
    lab.screen.isBlank = true
    try desk.look(1, ScreenLook(number: 1, maxEdge: 640, fps: 10, kbps: 1000))
    await lab.eventually { desk.loan == nil }
    #expect(lab.words == [.over(1, .failed)])
  }
}

@Suite("lent.hand") struct HandWatchTests {
  private let start = ContinuousClock.now

  @Test func aPressCountsAtOnceAndAMouseOnlyWhenItReallyMoves() {
    var state = HandWatch.State()
    state.movesCountFrom = start
    let first = state.hears(.move(2), at: start)
    let second = state.hears(.move(2), at: start + .milliseconds(100))
    #expect(!first && !second)
    // A table that shakes now and then.
    let afterPause = state.hears(.move(3), at: start + .seconds(5))
    let crossed = state.hears(.move(2), at: start + .milliseconds(5100))
    #expect(!afterPause && crossed && state.isTouched)
    let repeated = state.hears(.press, at: start + .seconds(6))
    #expect(!repeated, "it is said once")
    var pressed = HandWatch.State()
    let touched = pressed.hears(.press, at: start)
    #expect(touched)
  }
  /// The mouse that has just pressed "Let it go on" may move away, and a press counts even then.
  @Test func theHandThatLetItGoOnMayLeave() {
    var state = HandWatch.State()
    state.movesCountFrom = start + HandWatch.leaves
    let leaving = state.hears(.move(400), at: start + .seconds(1))
    #expect(!leaving)
    var other = state
    let pressed = other.hears(.press, at: start + .seconds(1))
    let returned = state.hears(.move(400), at: start + .seconds(4))
    #expect(pressed && returned)
  }
}
