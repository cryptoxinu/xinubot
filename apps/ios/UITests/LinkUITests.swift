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
    let before = fact("requests")
    send("a secret")
    seeText("Waiting to send")
    XCTAssertEqual(fact("requests"), before)
    XCTAssertEqual(fact("messages"), 1)
  }

  func testOffTheNetworkTheBannerOpensItsApp() {
    start("talks", trouble: "off-network")
    seeText("not connected to your private network")
    tap("link.action")
    wait(for: "network", 1)
  }

  /// Without a live link nothing can be signed, and the card says why.
  func testNothingIsSignedOffTheNetwork() {
    start("talks")
    open("sage")
    send("off")
    seeText("not connected to your private network")
    XCTAssertFalse(see("action.review").isEnabled)
  }
}
