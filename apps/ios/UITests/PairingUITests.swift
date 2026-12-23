import XCTest

/// The phone gets keys that count only after a yes on both sides (ST-01).
final class PairingUITests: DemoCase {
  private func scan(_ trouble: String = "") {
    start("unpaired", trouble: trouble)
    tap("welcome.pair")
    tap("demo.code")
  }

  private func fails(_ words: String, _ line: UInt = #line) {
    see("pairing.failure", line)
    seeText(words, line)
    wait(for: "keys", 0, line)
    tap("pairing.cancel", line)
    see("welcome.pair", line)
  }

  func testBothSaySoAndTheBotsAreThere() {
    scan()
    see("pairing.digits")
    XCTAssertEqual(fact("keys"), 0)
    tap("pairing.match")
    see("bot.sage")
    wait(for: "keys", 1)
  }

  func testNothingCountsWhileTheMacIsSilent() {
    scan("mac-is-silent")
    tap("pairing.match")
    see("pairing.waiting")
    stays("keys", 0)
    XCTAssertFalse(element("bot.sage").exists)
    tap("pairing.cancel")
    see("welcome.pair")
    wait(for: "keys", 0)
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
    tap("demo.link")
    fails("not a code from Xinu Host")
    XCTAssertEqual(fact("requests"), 0)
  }

  /// After a new face the old key is dead: reading and denying go on, and approving comes back with new keys.
  func testPairingAgainKeepsTheTalksAndApproves() {
    start("talks", trouble: "other-face")
    see("key.notice")
    tap("key.pair_again")
    tap("demo.code")
    tap("pairing.match")
    isGone("key.notice")
    open("sage")
    review()
    approve()
    stays("decisions", 1)
  }
}
