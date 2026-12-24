import XCTest

/// What the owner signs for longer than once (ST-14).
final class GrantSheetUITests: DemoCase {
  private func sheet(_ kind: String) {
    start(kind)
    open("poppy")
    review()
  }

  private func signs(_ choice: String) {
    sheet("card.approval")
    tap("signing.scroll")
    tap("signing.choice.\(choice)")
    let tainted = see("signing.covers.tainted")
    let disclosure = see("signing.covers.disclosure")
    XCTAssertEqual(tainted.value as? String, "0")
    XCTAssertEqual(disclosure.value as? String, "0")
    XCTAssertTrue(tainted.isEnabled)
    // The daemon did not offer this one.
    XCTAssertFalse(disclosure.isEnabled)
    approve()
    stays("decisions", 1)
    XCTAssertEqual(fact("grants"), 1)
    XCTAssertEqual(fact("faces"), 1)
  }

  func testAlways() { signs("always") }
  func testForTheTask() { signs("task") }

  func testApproveWaitsForTheEnd() {
    sheet("card.approval")
    XCTAssertFalse(see("signing.approve").isEnabled)
    approve()
    stays("decisions", 1)
    XCTAssertEqual(fact("grants"), 0)
  }

  func testARenewalRenewsAllAtOnce() {
    sheet("card.grant_renewal")
    seeText("Renew 2 permissions")
    approve()
    stays("faces", 1)
    isGone("action.review")
  }

  func testClosingSignsNothing() {
    sheet("card.approval")
    tap("signing.close")
    isGone("signing.sheet")
    stays("decisions", 0)
    XCTAssertEqual(fact("faces"), 0)
  }
}
