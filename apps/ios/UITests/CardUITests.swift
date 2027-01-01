import XCTest

/// Every kind of card in the running app: it is drawn, its actions are the ones of its kind, and an answer closes it.
final class CardUITests: DemoCase {
  private func show(_ kind: String, card: String? = nil) {
    start("card.\(kind)")
    open("poppy")
    see("card.\(card ?? kind)")
  }

  private func answer(_ action: String) {
    tap("action.\(action)")
    stays("answers", 1)
    isGone("action.\(action)")
  }

  /// The long card of a kind on a screen of its own, and back.
  private func openFully(_ kind: String, _ way: String, back: String = "card.done") {
    app.terminate()
    start("cards.\(kind)")
    open("poppy")
    for _ in 1...20 where !element(way).isHittable { app.swipeDown(velocity: 700) }
    tap(way)
    see(back).tap()
    isGone(back)
    see("card.\(kind)")
  }

  /// A short text is all there. A long one ends with the way to the rest.
  func testText() {
    show("text")
    XCTAssertFalse(element("text.more").exists)
    openFully("text", "text.more")
  }

  func testTable() {
    show("table")
    seeText("Pension Alder")
    openFully("table", "kit.act.all", back: "card.back")
  }

  func testTrip() {
    show("trip")
    seeText("Example Air")
  }

  /// A screen that a bot composed opens as a page under the face of the bot and its own title.
  func testView() {
    show("view")
    tap("kit.act.open")
    see("card.back")
    seeText("14:05, direct")
    XCTAssertTrue(element("card.back").isHittable)
    picture("view-page")
    tap("card.back")
    isGone("card.back")
    see("card.view")
  }

  func testQuestion() {
    show("question")
    answer("choice.1")
  }

  func testQuestionInOwnWords() {
    show("question")
    tap("action.own")
    let field = see("question.text")
    field.tap()
    field.typeText("The night train")
    tap("question.answer")
    stays("answers", 1)
  }

  func testDraft() {
    show("draft")
    XCTAssertTrue(element("card.draft").buttons["Send"].exists)
    seeText("You have never written to this address")
    tap("action.edit")
    let text = see("draft.text")
    text.tap()
    text.typeText("Thanks! ")
    tap("draft.save")
    stays("answers", 1)
    tap("card.done")
    seeText("Thanks!")
  }

  func testDraftIsDiscardedAfterAQuestion() {
    show("draft")
    tap("action.discard")
    XCTAssertEqual(fact("answers"), 0)
    app.sheets.buttons["Discard"].firstMatch.tap()
    stays("answers", 1)
  }

  func testApproval() {
    show("approval")
    review()
    seeText("Friday, 14 May")
    approve()
    stays("decisions", 1)
    isGone("action.review")
  }

  func testDenyNeedsNoFace() {
    show("approval")
    tap("action.deny")
    stays("decisions", 1)
    XCTAssertEqual(fact("faces"), 0)
  }

  /// In "Needs you" the button does what the swipe does: it can be taken back, and goes out when that time is over.
  func testNotNowCanBeTakenBack() {
    // One look at the screen can take a hosted Mac longer than the five seconds of the app.
    start("card.approval", ["XINU_OPEN": "inbox", "XINU_UNDO": "40"])
    tap("action.deny")
    tap("inbox.undo")
    see("action.review")
    stays("decisions", 0)
    tap("action.deny")
    see("inbox.undo")
    isGone("inbox.undo")
    stays("decisions", 1)
    XCTAssertEqual(fact("faces"), 0)
  }

  func testFile() {
    show("file")
    seeText("Places to stay")
    XCTAssertEqual(fact("links"), 0)
  }

  func testProgress() {
    show("progress")
    seeText("Put the prices side by side")
  }

  func testChallenge() {
    show("challenge")
    answer("done")
  }

  func testSignIn() {
    show("sign_in")
    answer("give_up")
  }

  func testProposal() {
    show("proposal")
    seeText("Prefers an aisle seat")
    answer("keep")
  }

  func testGrantRenewal() {
    show("grant_renewal")
    answer("dismiss")
  }

  func testNotice() {
    show("notice")
    answer("ack")
  }

  func testAKindFromTheFuture() {
    show("hologram")
    seeText("This needs a newer app")
    XCTAssertFalse(app.buttons["Approve"].exists)
    XCTAssertFalse(element("action.review").exists)
  }
}
