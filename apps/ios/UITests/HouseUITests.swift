import XCTest

/// The owner's devices on the phone, on the invented house of the demo.
final class HouseUITests: DemoCase {
  private func rooms(_ scene: String = "house", _ more: [String: String] = [:]) {
    start("scene.\(scene)", ["XINU_FACTS": "0", "XINU_OPEN": "rooms"].merging(more) { $1 })
    comesToRest("rooms.sentence")
  }

  /// A tile further down is looked for by pulling the page up.
  @discardableResult
  private func bring(_ id: String, _ line: UInt = #line) -> XCUIElement {
    let (part, field) = (element(id), element("rooms.talk"))
    for _ in 0..<12 {
      let floor = field.exists ? field.frame.minY : app.frame.maxY
      if part.exists, part.frame.maxY < floor, part.frame.minY > 120 { return part }
      let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
      from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -240)))
    }
    XCTFail("no \(id)", line: line)
    return part
  }

  private func says(_ id: String, _ words: String, _ line: UInt = #line) {
    let part = see(id, line)
    let found = expectation(
      for: NSPredicate(format: "label CONTAINS %@", words), evaluatedWith: part)
    XCTAssertEqual(
      XCTWaiter.wait(for: [found], timeout: Self.patience), .completed,
      "\(id) says “\(part.label)”, not “\(words)”", line: line)
  }

  func testATapSwitchesAndTheSentenceFollowsTheDevice() {
    rooms()
    XCTAssertEqual(
      see("rooms.sentence").label,
      "5 things are on. The front door is locked. Desk lamp does not answer.")
    XCTAssertEqual(see("count.Hall").label, "1 on")
    tap("tile.Hall light")
    says("tile.Hall light", "Off")
    says("rooms.sentence", "4 things are on.")
    isGone("count.Hall")
  }

  func testTheStripSwitchesAndLeadsToAllRooms() {
    start("scene.house", ["XINU_FACTS": "0"])
    comesToRest("strip.rooms")
    says("strip.rooms", "5 on · door locked")
    tap("strip.Big lamp")
    says("strip.Big lamp", "Off")
    says("strip.rooms", "4 on · door locked")
    tap("strip.all")
    says("rooms.sentence", "4 things are on.")
  }

  func testAThingThatDoesNotAnswerIsNeverShownAsOn() {
    rooms()
    bring("tile.Desk lamp").tap()
    says("tile.Desk lamp", "Desk lamp did not answer.")
    XCTAssertFalse(element("tile.Desk lamp").label.contains("On"))
  }

  /// A tap on the tile opens the sheet and no door. The one button there that opens it asks for a face first.
  func testATapOnTheLockOpensItsSheetAndOnlyAFaceUnlocksIt() {
    rooms("house", ["XINU_FACTS": "1"])
    let faces = fact("faces") ?? 0
    tap("tile.Front door")
    XCTAssertEqual(see("part.name").label, "Front door")
    says("part.opener", "Unlock")
    let words = NSPredicate(format: "label CONTAINS[c] 'unlock'")
    XCTAssertEqual(app.buttons.matching(words).firstMatch.identifier, "part.opener")
    stays("faces", faces)
    says("part.line", "Locked since")
    tap("part.opener")
    wait(for: "faces", faces + 1)
    says("part.line", "Unlocked")
  }

  func testAHoldOpensTheLampAndItsBarSetsTheLevel() {
    rooms()
    see("tile.Hall light").press(forDuration: 0.8)
    XCTAssertEqual(see("part.name").label, "Hall light")
    comesToRest("part.level")
    // A finger at a quarter from below sets about a quarter.
    see("part.level").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75)).tap()
    let isLow = NSPredicate { bar, _ in
      let words = (bar as? XCUIElement)?.value as? String ?? ""
      return Int(words.prefix { $0.isNumber }).map((20...30).contains) ?? false
    }
    let found = expectation(for: isLow, evaluatedWith: element("part.level"))
    XCTAssertEqual(XCTWaiter.wait(for: [found], timeout: Self.patience), .completed)
    // The first white is a candle's.
    tap("light.Candle white")
    let candle = element("light.Candle white")
    XCTAssertTrue(candle.wait(for: \.isSelected, toEqual: true, timeout: Self.patience))
  }

  /// The app is at work for a second as each of the two touches begins, so it hears of the whole press late. A tap still
  /// switches the lamp, and a hold still never does.
  func testAHoldNeverActsHoweverBusyTheAppIs() {
    rooms("house", ["XINU_BUSY": "2"])
    tap("tile.Hall light")
    says("tile.Hall light", "Off")
    says("rooms.sentence", "4 things are on.")
    see("tile.Hall light").press(forDuration: 0.8)
    XCTAssertEqual(see("part.name").label, "Hall light")
    says("part.line", "Off")
  }

  func testAPressThatMovesAwayDoesNothing() {
    rooms()
    let light = see("tile.Hall light").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    light.press(forDuration: 0.05, thenDragTo: light.withOffset(CGVector(dx: 60, dy: 0)))
    light.press(forDuration: 0.05, thenDragTo: light.withOffset(CGVector(dx: 0, dy: 120)))
    // What an act changes is there within two seconds.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
    XCTAssertTrue(see("rooms.sentence").label.hasPrefix("5 things are on."))
    XCTAssertFalse(element("part.name").exists)
  }

  func testAPlugIsAddedWithTheDigitsOnIt() {
    rooms()
    tap("rooms.add")
    says("add.sentence", "can be heard at home.")
    tap("add.yes")
    tap("add.type")
    let digits = see("add.digits")
    digits.tap()
    digits.typeText("34970112332")
    tap("add.send")
    see("add.added")
    tap("add.done")
    XCTAssertEqual(bring("tile.Plug").exists, true)
    seeText("14 things")
  }

  func testWithoutTheServerNothingIsSentAndNothingWaits() {
    start(
      "scene.house", trouble: "goes-away", ["XINU_OPEN": "rooms"])
    see("tile.Hall light")
    says("rooms.sentence", "No way to the server. This is how it was at")
    says("tile.Hall light", "Was on")
    tap("tile.Hall light")
    says("tile.Hall light", "Not sent: no way to the server.")
    stays("house", 0)
  }

  func testALockThatDidNotConfirmStandsAlone() {
    rooms("house.lost")
    XCTAssertEqual(
      see("rooms.sentence").label, "The lock did not confirm. Check the door.")
    says("tile.Front door", "Not known since")
    tap("rooms.check")
    says("tile.Front door", "Locked")
    says("rooms.sentence", "5 things are on. The front door is locked.")
  }

  /// The lock says yes and does nothing. Whoever looks at any time sees that it is on its way, or that nobody knows.
  func testALockThatSaysYesAndStaysOpenIsNeverCalledLocked() {
    rooms("house.stays")
    says("rooms.sentence", "The front door is unlocked.")
    tap("tile.Front door")
    XCTAssertEqual(see("part.safer").label, "Lock")
    tap("part.safer")
    says("part.line", "Not known since")
    pullDown("part")
    says("tile.Front door", "Not known since")
    XCTAssertEqual(
      see("rooms.sentence").label, "The lock did not confirm. Check the door.")
    tap("rooms.check")
    says("tile.Front door", "Unlocked")
  }

  func testAHouseOfSixtyIsWholeAndMoves() {
    rooms("house.large")
    XCTAssertTrue(see("rooms.sentence").label.hasPrefix("20 things are on."))
    bring("count.Living room")
    app.swipeUp(velocity: .fast)
    app.swipeUp(velocity: .fast)
    app.swipeUp(velocity: .fast)
    seeText("60 things in 12 rooms")
  }

  /// The field at the foot grows with the letters, and the end of the page stays above it.
  func testTheEndOfThePageIsClearOfTheFieldAtTheLargestLetters() {
    app.launchArguments = Self.largestText
    rooms()
    for _ in 0..<6 { app.swipeUp(velocity: .fast) }
    comesToRest("rooms.count")
    XCTAssertLessThanOrEqual(see("rooms.count").frame.maxY, see("rooms.talk").frame.minY)
    XCTAssertLessThanOrEqual(see("tile.Garage door").frame.maxY, see("rooms.talk").frame.minY)
    picture("light-largest-house-end")
  }

  /// Rule 99: what acts is 44 on both sides, and stands 12 from the next that acts, or 20 when one is a plain word.
  func testWhatActsIsLargeEnoughAndStandsApart() { actsAreLargeAndApart([]) }
  func testWhatActsStandsApartAtTheLargestLetters() { actsAreLargeAndApart(Self.largestText) }

  private func actsAreLargeAndApart(_ size: [String]) {
    // All that is too small or too near is told at once.
    continueAfterFailure = true
    app.launchArguments = size
    rooms()
    large(["rooms.add", "rooms.more", "tile.Hall light", "tile.Front door", "rooms.talk"])
    see("tile.Hall light").press(forDuration: 0.8)
    comesToRest("part.level")
    large(["part.level", "light.Candle white", "light.Warm white"])
    rooms("house.lost")
    large(["rooms.check"])
    rooms()
    tap("rooms.add")
    comesToRest("add.sentence")
    XCTAssertEqual(see("add.not_mine").label, "Do not offer again")
    apart(["add.not_mine", "add.yes"], by: 20)
    rooms("house.stays")
    tap("tile.Front door")
    comesToRest("part.safer")
    large(["part.safer"])
    pullDown("part")
    tap("rooms.more")
    app.buttons["What is connected"].tap()
    comesToRest("connected.remove")
    large(["connected.remove"])
    start("scene.house", ["XINU_FACTS": "0"])
    comesToRest("strip.rooms")
    large(["strip.rooms", "strip.Hall light", "strip.Big lamp", "strip.all"])
    start("scene.house", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    comesToRest("action.undo")
    large(["action.undo"])
  }

  private func large(_ ids: [String], _ line: UInt = #line) {
    for id in ids {
      let frame = see(id, line).frame
      XCTAssertGreaterThanOrEqual(min(frame.width, frame.height), 43.9, id, line: line)
    }
  }

  private func apart(_ ids: [String], by space: CGFloat, _ line: UInt = #line) {
    large(ids, line)
    for (one, next) in zip(ids, ids.dropFirst()) {
      let (a, b) = (element(one).frame, element(next).frame)
      let gap = max(b.minX - a.maxX, a.minX - b.maxX, b.minY - a.maxY, a.minY - b.maxY)
      XCTAssertGreaterThanOrEqual(gap, space - 0.1, "\(one) and \(next)", line: line)
    }
  }
}
