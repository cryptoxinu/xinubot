import XCTest

/// From a table to what was changed in one of its rows, in the running app: Undo, the way to the talk, and the ticks.
final class TrackerUITests: DemoCase {
  private func changes() {
    start("tracker")
    open("poppy")
    tap("kit.act.changes")
    tap("record.rec_01JZ0000000000000000000001")
    see("revision.2")
  }

  func testAChangeIsTakenBack() {
    changes()
    picture("tracker-changes")
    tap("record.undo")
    see("revision.3")
    tap("record_changes.close")
    isGone("record_changes")
  }

  func testASourceLeadsToTheTalk() {
    changes()
    tap("record.source")
    seeText("Alder wants to meet. Send them the deck.")
  }

  func testWhatIsNotTickedIsLeftOut() {
    start("tracker")
    open("poppy")
    tap("tick.rec_1:stage")
    // The words of a button are its name, and no text of their own.
    XCTAssertEqual(see("proposal.take").label, "Take 2 of 3")
  }

  func testMailCorrectionInTheTalkOpensTheApprovedRowsHistory() {
    start("scene.figures")
    open("poppy")
    see("card.proposal")
    seeText("3.9 million USD")
    seeText("4.1")
    XCTAssertTrue(see("figure.add_date").isEnabled)
    XCTAssertFalse(element("figure.approve").exists)
    XCTAssertFalse(element("action.keep").exists)
    picture("figures-talk")
    tap("proposal.changes")
    see("revision.1")
    picture("figures-history")
  }

  func testNeedsYouRejectsOnlyTheCorrection() {
    start("scene.figures", ["XINU_OPEN": "inbox"])
    see("inbox.proposal")
    see("figure.reject")
    XCTAssertFalse(element("suggestion.keep").exists)
    picture("figures-inbox")
    tap("figure.reject")
    seeText("Rejecting keeps the approved figure")
    tap("figure.remove")
    isGone("inbox.proposal")
  }

  func testCompanyFiguresOpensTheSameOfferFromYou() {
    start("scene.figures")
    tap("roster.you")
    tap("you.figures")
    see("figures.refresh")
    seeText("3.9 million USD")
    seeText("mail_october_02")
    seeText("Date missing")
    let addDate = see("figure.add_date")
    XCTAssertGreaterThan(addDate.frame.midX, see("figure.change").frame.midX)
    picture("figures-page")
    tap("figure.change")
    see("figure.edit.date")
    tap("figure.cancel")
    tap("figure.add_date")
    see("figure.edit.date")
    picture("figures-edit")
  }
}
