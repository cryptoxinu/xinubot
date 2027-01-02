import XCTest

/// An offer from invented mail, through each of the Mac's entry points.
@MainActor
final class MacFigureTests: MacCase {
  private func picture(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  func testTheSameCorrectionInATalkNeedsYouAndCompanyFigures() throws {
    try start("scene.figures", at: "bot.poppy")
    try see("card.proposal")
    XCTAssertTrue(try see("figure.add_date").isEnabled)
    XCTAssertFalse(element("figure.approve").exists)
    XCTAssertFalse(element("action.keep").exists)
    let facts = try reach().map(\.words)
    XCTAssertTrue(facts.contains { $0.contains("3.9 million USD") })
    XCTAssertTrue(facts.contains { $0.contains("4.1") })
    picture("figures-talk")
    try go("inbox")
    try see("inbox.proposal")
    try see("figure.change")
    XCTAssertFalse(element("suggestion.keep").exists)
    picture("figures-inbox")
    try go("you")
    try see("you.figures").click()
    try see("figures.refresh")
    XCTAssertGreaterThan(try see("figure.add_date").frame.midX, try see("figure.change").frame.midX)
    picture("figures-page")
    try see("proposal.changes").click()
    try see("revision.1")
    picture("figures-history")
  }
}
