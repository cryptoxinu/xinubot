import XCTest

/// From a phone that knows no Mac to the first answer, and the screens for what waits, what is spent and how the Mac
/// does.
final class SetupUITests: DemoCase {
  private var taps = 0

  private func touch(_ id: String, _ line: UInt = #line) {
    tap(id, line)
    taps += 1
  }

  private func sign(_ line: UInt = #line) {
    if readsToTheEnd(see("signing.approve", line), line) { taps += 1 }
    touch("signing.approve", line)
    isGone("signing.sheet", line)
  }

  /// Rule 49: at most 20 taps from the first screen to the first answer.
  func testFromNothingToTheFirstAnswer() {
    start("new")
    touch("welcome.pair")
    // The camera reads the code by itself. This tap stands for it and is not counted.
    reads("demo.code")
    see("pairing.digits")
    picture("setup-digits")
    touch("pairing.match")

    // The screen comes by itself, with one thing to do.
    see("setup.next")
    picture("setup")
    touch("setup.next")
    see("limits.sign")
    picture("limits")
    touch("limits.sign")
    see("signing.sheet")
    picture("limits-signing")
    sign()
    touch("limits.done")

    see("setup.model_key")
    touch("setup.next")
    see("sign_ins")
    picture("sign-ins")
    touch("door.claude-key")
    touch("sign_in.secret")
    picture("key")
    // The key of the keyboard that ends the line hands it over.
    element("sign_in.secret").typeText("good-key\n")
    taps += 1
    see("sign_in.allow")
    touch("sign_in.trains")
    picture("key-who-may-use-it")
    touch("sign_in.allow")
    see("signing.sheet")
    picture("key-signing")
    sign()
    touch("header.back")

    see("setup.next")
    picture("setup-ask")
    touch("setup.next")
    touch("composer.text")
    element("composer.text").typeText("Good morning")
    touch("composer.send")
    seeText("Good morning")
    see("message.bot")
    wait(for: "missing", 0)
    XCTAssertLessThanOrEqual(taps, 20)
    // All amounts together, and the key.
    XCTAssertEqual(fact("faces"), 2)
  }

  /// A key without the statement about training answers nobody. The page asks for the statement and opens that key.
  func testTheStatementThatWasLeftOpenIsAskedFor() {
    start("fresh")
    tap("setup.next")
    tap("limits.sign")
    see("signing.sheet")
    sign()
    tap("limits.done")
    step("setup.model_key", says: "Sign in to a model")
    tap("setup.next")
    tap("door.claude-key")
    tap("sign_in.secret")
    element("sign_in.secret").typeText("good-key\n")
    tap("sign_in.allow")
    see("signing.sheet")
    sign()
    tap("header.back")

    step("setup.model_key", says: "Confirm that Claude does not train")
    picture("setup-statement")
    tap("setup.next")
    tap("sign_in.change")
    tap("sign_in.trains")
    tap("sign_in.allow")
    see("signing.sheet")
    sign()
    step("setup.ask", says: "Ask your first question")
  }

  private func step(_ id: String, says words: String, _ line: UInt = #line) {
    let row = see(id, line)
    let isSaid = expectation(
      for: NSPredicate(format: "label CONTAINS %@", words), evaluatedWith: row)
    XCTAssertEqual(
      XCTWaiter.wait(for: [isSaid], timeout: Self.patience), .completed,
      "\(id) says “\(row.label)”", line: line)
  }

  func testAChangeOfTheRulesIsDropped() {
    start("talks")
    touch("roster.you")
    touch("you.mac")
    see("mac.parts")
    picture("mac")
    touch("mac.waiting")
    seeText("Poppy may create events")
    picture("waiting")
    touch("change.drop")
    isGone("change.drop")
    XCTAssertEqual(fact("faces"), 0)
  }

  /// Pause works at once and asks for nothing. Letting them work again is signed.
  func testPauseAndResume() {
    start("talks")
    touch("roster.needs")
    see("inbox")
    picture("inbox")
    touch("inbox.pause")
    see("inbox.paused")
    picture("inbox-paused")
    XCTAssertEqual(fact("faces"), 0)
    touch("inbox.resume")
    see("signing.sheet")
    sign()
    isGone("inbox.paused")
    XCTAssertEqual(fact("faces"), 1)
  }

  /// A device that somebody let in is told also before the first talk, where no card can stand.
  func testANewDevice() {
    start("empty", trouble: "new-device")
    see("alarm.newdevice")
    tap("roster.you")
    tap("you.needs")
    see("inbox.newdevice")
    picture("inbox-newdevice")
    tap("inbox.newdevice")
    see("newdevice.remove")
    tap("newdevice.know")
    isGone("newdevice")
    tap("header.back")
    isGone("inbox.newdevice")
    seeText("Your bots will ask here when something does.")
  }

  /// Nobody could answer for the new device once this one is gone, so that is asked before anything goes.
  func testUnpairingAsksWhoseTheOthersAre() {
    whose("whose")
    XCTAssertFalse(element("whose.unpair").isEnabled)
    tap("whose.cancel")
    isGone("whose")
    XCTAssertEqual(fact("keys"), 1)
    unpair()
    tap("whose.not_me")
    tap("whose.unpair")
    see("welcome.pair")
    wait(for: "keys", 0)
  }

  func testTheLargestLettersWhenUnpairing() {
    app.launchArguments = Self.largestText
    whose("largest-whose")
    tap("whose.mine")
    tap("whose.unpair")
    see("welcome.pair")
  }

  /// A lost phone goes from another one, and what it began ends with it (R-578).
  func testALostPhoneIsRemoved() {
    start("talks", trouble: "whose")
    tap("roster.you")
    tap("you.device")
    tap("device.other")
    see("remove.work")
    tap("remove.lost")
    picture("remove-device")
    tap("remove.do")
    isGone("remove")
    isGone("device.other")
  }

  /// A Mac shows its code, this phone reads it, and the owner signs for that Mac (L35, rule 3).
  func testAMacIsLetIn() {
    start("talks")
    tap("roster.you")
    tap("you.device")
    tap("device.add_mac")
    reads("demo.link")
    see("add_mac.other")
    picture("add-mac")
    tap("demo.mac_code")
    see("signing.sheet")
    picture("let-mac-in")
    sign()
    see("device.other")
  }

  private func whose(_ name: String) {
    start("talks", trouble: "whose")
    tap("roster.you")
    // At the largest letters it is one of the last cards below each other, and not made before it comes near.
    reach("you.device")
    unpair()
    picture(name)
  }

  private func unpair() {
    tap("device.unpair")
    let remove = app.buttons["Remove everything"].firstMatch
    XCTAssertTrue(comes(remove))
    remove.tap()
    see("whose")
  }

  func testWhatIsSpent() {
    start("talks")
    // Its frame is that of the button, not of the bar in which it stands alone until the bots are there.
    XCTAssertLessThan(see("roster.you").frame.width, 100)
    see("roster.search")
    XCTAssertLessThan(element("roster.you").frame.width, 100)
    touch("roster.you")
    comesToRest("you.models")
    picture("you")
    touch("you.models")
    see("models.month")
    seeText("left of")
    picture("models")
  }

  /// Everything can still be read and reached at the largest letters.
  func testTheLargestLetters() {
    app.launchArguments = Self.largestText
    start("fresh")
    see("setup.next")
    picture("largest-setup")
    // It comes after the words then, and the tap scrolls to it.
    tap("setup.next")
    see("limits.sign")
    picture("largest-limits")
    tap("limits.sign")
    see("signing.sheet")
    app.terminate()
    start("talks")
    tap("roster.needs")
    see("inbox")
    picture("largest-inbox")
    tap("header.back")
    tap("roster.you")
    picture("largest-you")
    reach("you.models")
    see("models.month")
    picture("largest-models")
  }
}
