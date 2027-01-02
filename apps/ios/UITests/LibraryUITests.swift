import XCTest

final class LibraryUITests: DemoCase {
  func testLibraryFromPoppyKeepsTheChosenBotAfterOpeningAResult() {
    start("tasks", ["XINU_OPEN": "bot.poppy"])
    tap("bot.library")
    XCTAssertEqual(see("library.scope").label, "Bot, Poppy")
    tap("library.scope")
    app.buttons["Atlas"].firstMatch.tap()
    searchAndReturn(in: "Bot, Atlas")
    tap("header.back")
    see("bot.library")
  }

  func testLibraryFromYouKeepsTheSpaceAfterOpeningAResult() {
    start("tasks")
    tap("roster.you")
    tap("you.library")
    searchAndReturn(in: "Space, Personal")
    tap("header.back")
    see("roster.you")
  }

  private func searchAndReturn(in scope: String) {
    let rows = app.buttons.matching(identifier: "library.ability")
    XCTAssertTrue(comes(rows.element(boundBy: 1)))
    XCTAssertEqual(see("library.scope").label, scope)
    // Only Trip search mentions fares. Trip receipts must disappear.
    let field = see("library.search")
    field.tap()
    field.typeText("fares\n")
    let filtered = expectation(for: NSPredicate(format: "count == 1"), evaluatedWith: rows)
    wait(for: [filtered], timeout: Self.patience)
    XCTAssertTrue(rows.firstMatch.label.contains("Trip search"))
    rows.firstMatch.tap()
    see("task.origin")
    seeText("Trip search")
    tap("can_do.done")
    isGone("task.origin")

    XCTAssertEqual(see("library.scope").label, scope)
    XCTAssertEqual(see("library.search").value as? String, "fares")
    XCTAssertTrue(see("library.ability").label.contains("Trip search"))
    XCTAssertEqual(rows.count, 1)
  }
}
