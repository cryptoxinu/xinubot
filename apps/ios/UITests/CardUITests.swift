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

  /// A short text is all there. A long one ends with the way to the rest, on a screen of its own.
  func testText() {
    show("text")
    XCTAssertFalse(element("text.more").exists)
    start("cards.text")
    open("poppy")
    tap("text.more")
    seeText("Paragraph 9 of the letter.")
    tap("card.done")
    isGone("card.done")
    see("card.text")
  }

  func testTable() {
    show("table")
    seeText("Pension Alder")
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
    // Nothing sends until the lane that sends adds its part.
    XCTAssertFalse(element("card.draft").buttons["Send"].exists)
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

  func testFile() {
    show("file")
    seeText("Places to stay.csv")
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
    seeText("Update the app")
    XCTAssertFalse(app.buttons["Approve"].exists)
    XCTAssertFalse(element("action.review").exists)
  }
}
