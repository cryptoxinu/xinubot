import XCTest

/// What the app does when the line is cut or somebody else is at its end.
final class LinkUITests: DemoCase {
  /// The daemon took the approval and its answer was lost, twice. It counts once, and each try has a nonce of its own
  /// (ST-06).
  func testAnApprovalWhoseAnswerIsLostCountsOnce() {
    start("talks", trouble: "lost-answers")
    open("sage")
    review()
    approve()
    wait(for: "tries", 3)
    stays("decisions", 1)
    XCTAssertEqual(fact("faces"), 1)
    XCTAssertEqual(fact("repeated"), 0)
  }

  func testAMessageWhoseAnswerIsLostIsThereOnce() {
    start("talks", trouble: "lost-answers")
    open("sage")
    send("hello")
    seeText("Noted: hello")
    stays("messages", 1)
    stays("doubled", 0)
  }

  /// A server with another key gets the greeting and nothing else (ST-05).
  func testAnImpostorGetsNothing() {
    start("talks", trouble: "impostor")
    see("link.banner")
    seeText("did not prove that it is your Mac")
    stays("requests", 0)
  }

  func testAnImpostorInTheMiddleOfATalkGetsNothing() {
    start("talks")
    open("sage")
    send("impostor")
    seeText("did not prove that it is your Mac")
    send("a secret")
    seeText("Waiting to send")
    // Not the count of all requests: one that left before the change can be counted late.
    stays("strayed", 0)
    XCTAssertEqual(fact("messages"), 1)
  }

  func testInternetWithoutAWayToTheHost() {
    start("talks", trouble: "no-way")
    seeText("Cannot reach your bot’s computer")
    see("link.action")
  }

  /// Without a live link nothing can be signed, and the card says why.
  func testNothingIsSignedWithoutInternet() {
    start("talks")
    open("sage")
    send("off")
    seeText("No internet")
    XCTAssertFalse(see("action.review").isEnabled)
  }
}
