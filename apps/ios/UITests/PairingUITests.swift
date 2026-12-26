import XCTest

/// The phone gets keys that count only after a yes on both sides (ST-01).
final class PairingUITests: DemoCase {
  private func scan(_ trouble: String = "") {
    start("unpaired", trouble: trouble)
    tap("welcome.pair")
    reads("demo.code")
  }

  private func fails(_ words: String, _ line: UInt = #line) {
    see("pairing.failure", line)
    seeText(words, line)
    wait(for: "keys", 0, line)
    wait(for: "spare", 0, line)
    tap("pairing.cancel", line)
    see("welcome.pair", line)
  }

  func testBothSaySoAndTheBotsAreThere() {
    scan()
    see("pairing.digits")
    XCTAssertEqual(fact("keys"), 0)
    tap("pairing.match")
    see("bot.poppy")
    wait(for: "keys", 1)
  }

  func testNothingCountsWhileTheMacIsSilent() {
    scan("mac-is-silent")
    tap("pairing.match")
    see("pairing.waiting")
    stays("keys", 0)
    XCTAssertFalse(element("bot.poppy").exists)
    tap("pairing.cancel")
    see("welcome.pair")
    wait(for: "keys", 0)
    wait(for: "spare", 0)
  }

  func testNoOnThePhone() {
    scan()
    tap("pairing.no")
    fails("One side said no")
  }

  func testNoOnTheMac() {
    scan("mac-says-no")
    tap("pairing.match")
    fails("One side said no")
  }

  func testACodeWhoseTimeIsOver() {
    scan("old-code")
    fails("the time ran out")
  }

  func testAnotherComputerAnswers() {
    scan("impostor")
    fails("is not the one that showed this code")
    XCTAssertEqual(fact("requests"), 0)
  }

  func testALinkIsNoCode() {
    start("unpaired")
    tap("welcome.pair")
    reads("demo.link")
    fails("not a code from Xinu Host")
    XCTAssertEqual(fact("requests"), 0)
  }

  /// After a new face the old key is dead: reading and denying go on, and approving comes back with new keys.
  func testPairingAgainKeepsTheTalksAndApproves() {
    start("talks", trouble: "other-face")
    tap("key.notice")
    tap("key.pair_again")
    reads("demo.code")
    tap("pairing.match")
    isGone("key.notice")
    open("poppy")
    review()
    approve()
    stays("decisions", 1)
  }

  /// What is here belongs to the first Mac. Another one is told apart before it gets a word, and removing comes first.
  func testAnotherMacNeedsAnEmptyPhone() {
    start("talks", trouble: "other-face")
    tap("key.notice")
    tap("key.pair_again")
    reads("demo.other_code")
    see("pairing.unproven")
    XCTAssertEqual(fact("keys"), 1)
    tap("pairing.remove")
    let remove = app.buttons["Remove everything"].firstMatch
    XCTAssertTrue(comes(remove))
    remove.tap()
    see("welcome.pair")
    wait(for: "keys", 0)
    XCTAssertFalse(element("bot.poppy").exists)
  }

  /// R-544. A restored Mac that has no proof gets a new device and nothing else. What was not sent can be copied.
  func testAMacWithoutTheProofIsToldNothing() {
    start("talks", trouble: "another-mac")
    tap("link.banner")
    tap("link.pair_again")
    reads("demo.code")
    see("pairing.unproven")
    isWhole("This Mac does not know this phone", lines: 2)
    XCTAssertTrue(see("pairing.lost").label.contains("2 messages"))
    picture("another-mac")
    XCTAssertEqual(fact("messages"), 0)
    tap("pairing.as_new")
    tap("pairing.match")
    see("bot.poppy")
    tap("alarm.kept")
    seeText("move the dentist to Friday")
    picture("not-sent")
    tap("kept.copy")
    XCTAssertEqual(fact("messages"), 0)
    tap("kept.delete")
    app.buttons["Delete"].firstMatch.tap()
    isGone("kept")
    isGone("alarm.kept")
  }

  func testAMacWithoutTheProofWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    start("talks", trouble: "another-mac")
    tap("link.banner")
    tap("link.pair_again")
    reads("demo.code")
    see("pairing.unproven")
    isWhole("This Mac does not know this phone", lines: 3)
    picture("largest-another-mac")
    tap("pairing.as_new")
    see("pairing.match")
  }

  /// A title that is cut to one line still has all its words for a test, so its height says it.
  private func isWhole(_ title: String, lines: CGFloat) {
    let height = app.staticTexts[title].firstMatch.frame.height
    let size: UIContentSizeCategory =
      app.launchArguments.isEmpty ? .large : .accessibilityExtraExtraExtraLarge
    let line = UIFont.preferredFont(
      forTextStyle: .title1, compatibleWith: UITraitCollection(preferredContentSizeCategory: size)
    ).lineHeight
    XCTAssertGreaterThan(height, line * (lines - 0.5), "“\(title)” is cut")
  }

  /// The new Mac was made from the backup of the first. One code, and everything goes on.
  func testAMacInThePlaceOfTheFirstTakesThePhoneBack() {
    start("talks", trouble: "replaced-mac")
    tap("link.banner")
    see("link.pair_again")
    picture("mac-replaced")
    tap("link.pair_again")
    reads("demo.other_code")
    seeText("This Mac came back from a backup")
    picture("mac-restored")
    tap("pairing.match")
    // What came back opens by itself, before the bots go on (R-564).
    see("put_back.go_on")
    seeText("7 entries of the log came after that and are gone.")
    tap("put_back.close")
    isGone("put_back")
    see("bot.poppy")
    // This Mac is reached again, and everything on it waits for the owner.
    banner("Paused on your Mac")
    wait(for: "keys", 1)
  }

  /// The first Mac was not gone after all. Two at work would do things twice.
  func testTheEarlierMacIsPausedBeforeTheOtherTakesOver() {
    start("talks", trouble: "other-face,two-macs")
    tap("key.notice")
    tap("key.pair_again")
    reads("demo.other_code")
    seeText("Your earlier Mac still answers")
    picture("earlier-mac")
    tap("pairing.pause_earlier")
    seeText("Your earlier Mac is paused")
    XCTAssertEqual(fact("pauses"), 1)
    tap("pairing.match")
    see("put_back.go_on")
    tap("put_back.close")
    isGone("put_back")
    see("bot.poppy")
    wait(for: "keys", 1)
  }

  /// Xinu Bot did not come up on the first Mac: it does nothing, and it can take no pause yet.
  func testAnEarlierMacThatIsDownSaysSo() {
    start("talks", trouble: "other-face,two-macs,earlier-down")
    tap("key.notice")
    tap("key.pair_again")
    reads("demo.other_code")
    seeText("Your earlier Mac still answers")
    tap("pairing.pause_earlier")
    seeText("Xinu Bot did not come up on it")
    picture("earlier-mac-down")
    tap("pairing.match")
    // What came back opens by itself, before the bots go on (R-564).
    see("put_back.go_on")
    tap("put_back.close")
    isGone("put_back")
    see("bot.poppy")
    tap("earlier.banner")
    tap("earlier.pause")
    seeText("Xinu Bot did not come up on it")
    picture("earlier-mac-down-later")
  }

  /// The owner went on without a pause. The earlier Mac is still named afterwards, and what was written in a talk that
  /// the backup did not have is not lost.
  func testWhatIsLeftAfterTheOtherMacTookOver() {
    start("talks", trouble: "other-face,two-macs,old-backup")
    open("poppy")
    write("canary draft")
    tap("header.back")
    tap("key.notice")
    tap("key.pair_again")
    reads("demo.other_code")
    seeText("Your earlier Mac still answers")
    tap("pairing.match")
    // What came back opens by itself, before the bots go on (R-564).
    see("put_back.go_on")
    tap("put_back.close")
    isGone("put_back")
    see("bot.poppy")
    see("left.banner")
    see("earlier.banner")
    picture("after-the-move")
    tap("earlier.banner")
    picture("earlier-mac-later")
    tap("earlier.pause")
    isGone("earlier.banner")
    XCTAssertEqual(fact("pauses"), 1)
    tap("left.banner")
    see("left.item")
    seeText("canary draft")
    picture("not-in-the-backup")
    tap("left.move")
    app.buttons["Poppy"].firstMatch.tap()
    let entry = see("composer.text")
    XCTAssertEqual(entry.value as? String, "canary draft")
    XCTAssertEqual(fact("messages"), 0)
  }

  func testDataThatStaysBlocksPairing() {
    start("unpaired", trouble: "stuck-data")
    see("rest.remove")
    picture("old-data")
    XCTAssertFalse(element("welcome.pair").exists)
    tap("rest.remove")
    see("welcome.pair")
  }
}
