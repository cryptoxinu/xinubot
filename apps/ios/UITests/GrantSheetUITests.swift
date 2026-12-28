import XCTest

/// What the owner signs for longer than once (ST-14).
final class GrantSheetUITests: DemoCase {
  private func sheet(_ kind: String) {
    start(kind)
    open("poppy")
    review()
  }

  private func signs(_ choice: String, grants: Int, sheets: Int) {
    sheet("card.approval")
    choose(choice)
    // The usual limits stand there in words. To widen them is a step of its own.
    seeText("It asks you first once the bot has read outside text")
    XCTAssertFalse(element("signing.covers.tainted").exists)
    tap("signing.limits")
    let tainted = see("signing.covers.tainted")
    let disclosure = see("signing.covers.disclosure")
    XCTAssertEqual(tainted.value as? String, "0")
    XCTAssertEqual(disclosure.value as? String, "0")
    XCTAssertTrue(tainted.isEnabled)
    // The daemon did not offer this one.
    XCTAssertFalse(disclosure.isEnabled)
    approve()
    stays("decisions", 1)
    XCTAssertEqual(fact("grants"), grants)
    XCTAssertEqual(fact("sheets"), sheets)
    XCTAssertEqual(fact("faces"), 1)
  }

  /// "Always" signs the whole sheet of what the bot may do alone. A task gets a permission of its own.
  func testAlways() { signs("always", grants: 0, sheets: 1) }
  func testForTheTask() { signs("task", grants: 1, sheets: 0) }

  func testApproveWaitsForTheEnd() {
    // With these letters the content is longer than the sheet can be.
    app.launchArguments = Self.largestText
    sheet("card.approval")
    XCTAssertFalse(see("signing.approve").isEnabled)
    approve()
    stays("decisions", 1)
    XCTAssertEqual(fact("grants"), 0)
    XCTAssertEqual(fact("sheets"), 0)
  }

  func testARenewalRenewsAllAtOnce() {
    sheet("card.grant_renewal")
    seeText("Renew 2 permissions")
    let first = see("signing.renew.grt_01JZ0000000000000000000001").label
    XCTAssertTrue(first.contains("Poppy") && first.contains("me@example.com"))
    readsToTheEnd(see("signing.approve"))
    let second = see("signing.renew.grt_01JZ0000000000000000000002").label
    XCTAssertTrue(second.contains("Poppy") && second.contains("timetable.example"))
    approve()
    stays("faces", 1)
    isGone("action.review")
  }

  /// A change of the rules is signed, put off or dropped, and dropping it needs no face.
  func testAChangeOfTheRulesIsDropped() {
    start("empty", ["XINU_OPEN": "sign.rules"])
    see("signing.approve")
    see("signing.not_now")
    tap("signing.drop")
    isGone("signing.sheet")
    XCTAssertEqual(fact("faces"), 0)
  }

  /// The sheet stays with one line, for the owner would think that the change holds now.
  func testWhatCountsLaterSaysSo() {
    start("empty", trouble: "counts-later", ["XINU_OPEN": "sign.rules"])
    let button = see("signing.approve")
    if !button.isEnabled { tap("signing.scroll") }
    XCTAssertTrue(button.wait(for: \.isEnabled, toEqual: true, timeout: Self.patience))
    button.tap()
    XCTAssertEqual(see("signing.note").label, "This counts as soon as Xinu Host answers.")
    XCTAssertFalse(element("signing.approve").exists)
    picture("counts later")
    tap("signing.done")
    isGone("signing.sheet")
  }

  /// Full access is one signature, and one tap takes it back without a face.
  func testFullAccessIsSignedOnceAndTakenBackWithATap() {
    start("talks", ["XINU_OPEN": "access"])
    tap("access.on")
    see("signing.sheet")
    XCTAssertEqual(fact("faces"), 0)
    approve()
    see("access.send.known")
    stays("faces", 1)
    tap("access.off")
    see("access.on")
    XCTAssertEqual(fact("faces"), 1)
  }

  func testClosingSignsNothing() {
    sheet("card.approval")
    pullDown("signing.sheet")
    stays("decisions", 0)
    XCTAssertEqual(fact("faces"), 0)
  }
}
