import XCTest

/// What the app does when the line is cut or somebody else is at its end.
final class LinkUITests: DemoCase {
  /// The daemon took the approval and its answer was lost, twice. It counts once, and each try has a nonce of its own
  /// (ST-06).
  func testAnApprovalWhoseAnswerIsLostCountsOnce() {
    start("talks", trouble: "lost-answers")
    open("poppy")
    review()
    approve()
    wait(for: "tries", 3)
    stays("decisions", 1)
    XCTAssertEqual(fact("faces"), 1)
    XCTAssertEqual(fact("repeated"), 0)
  }

  func testAMessageWhoseAnswerIsLostIsThereOnce() {
    start("talks", trouble: "lost-answers")
    open("poppy")
    send("hello")
    seeText("Noted: hello")
    stays("messages", 1)
    stays("doubled", 0)
  }

  /// A server with another key gets the greeting and nothing else (ST-05).
  func testAnImpostorGetsNothing() {
    start("talks", trouble: "impostor")
    banner("This is not your Mac")
    tap("link.banner")
    seeText("did not prove that it is your Mac")
    see("link.pair_again")
    stays("requests", 0)
  }

  func testAnImpostorInTheMiddleOfATalkGetsNothing() {
    start("talks")
    open("poppy")
    send("impostor")
    banner("This is not your Mac")
    send("a secret")
    seeText("Waiting to send")
    // Not the count of all requests: one that left before the change can be counted late.
    stays("strayed", 0)
    XCTAssertEqual(fact("messages"), 1)
  }

  func testInternetWithoutAWayToTheHost() {
    start("talks", trouble: "no-way")
    banner("Not connected")
    tap("link.banner")
    seeText("cannot be reached from here")
    tap("link.action")
    isGone("link.sheet")
  }

  /// Whoever chose one relay alone reads that it is this one, and can let the other take over (R-355).
  func testTheChosenRelayIsNamedWhenItIsSilent() {
    start("talks", trouble: "no-way,own-only")
    banner("Not connected")
    tap("link.banner")
    seeText("Our relay does not answer")
    seeText("You chose it alone")
    picture("light-only-ours")
    tap("link.automatic")
    // Here nothing leads to the Mac, and the page says so.
    comesToRest("link.problem")
    see("link.action")
    XCTAssertTrue(element("link.sheet").exists, "the page went with the first try to connect")
  }

  /// Without a live link nothing can be signed, and the card says why.
  func testNothingIsSignedWithoutInternet() {
    start("talks")
    open("poppy")
    send("off")
    banner("No internet")
    XCTAssertFalse(see("action.review").isEnabled)
  }

  /// Before the first list has come, nobody knows that there are no bots.
  func testTheFirstStartDoesNotSayThatThereAreNoBots() {
    start("talks", trouble: "slow-list")
    see("coming")
    XCTAssertFalse(app.staticTexts["No bots yet"].exists)
    XCTAssertFalse(element("roster.search").exists)
  }
}
