import XCTest

@MainActor
final class MacLibraryTests: MacCase {
  func testLibraryFromAtlasKeepsTheChosenSpaceAcrossBack() throws {
    try start("tasks", at: "page.atlas")
    try see("bot.library").click()
    try searchAndReturn(in: "Bot, Atlas")

    // Leave the page itself with a scope different from the one it opened with.
    try see("library.scope").click()
    let personal = app.menuItems["Personal"].firstMatch
    try wait("Personal is in the scope menu") { personal.exists }
    personal.click()
    try checkResult(in: "Space, Personal")
    try see("roster.settings").click()
    try see("you.library")
    isGone("library.search")
    try see("header.back").click()
    try checkResult(in: "Space, Personal")
    try see("header.back").click()
    try see("bot.library")
  }

  func testLibraryFromYouKeepsTheSpaceAfterOpeningAResult() throws {
    try start("tasks", at: "you")
    try see("you.library").click()
    try searchAndReturn(in: "Space, Personal")
    try see("header.back").click()
    try see("you.library")
  }

  private var rows: XCUIElementQuery { app.buttons.matching(identifier: "library.ability") }

  private func searchAndReturn(in scope: String) throws {
    try checkScope(scope)
    try wait("Trip search and Trip receipts are both listed") { rows.count == 2 }
    let field = try see("library.search")
    field.click()
    field.typeText("fares")
    try checkResult(in: scope)
    rows.firstMatch.click()
    try see("task.origin")
    try wait("the Trip search note is open") { app.staticTexts["Trip search"].firstMatch.exists }
    try see("can_do.done").click()
    isGone("task.origin")
    try checkResult(in: scope)
  }

  private func checkScope(_ scope: String) throws {
    let picker = try see("library.scope")
    try wait("the Library shows \(scope)") { picker.label == scope || picker.title == scope }
  }

  private func checkResult(in scope: String) throws {
    try checkScope(scope)
    XCTAssertEqual(try see("library.search").value as? String, "fares")
    try wait("only Trip search mentions fares") {
      guard rows.count == 1 else { return false }
      let row = rows.firstMatch
      return row.label.contains("Trip search") || row.title.contains("Trip search")
    }
  }
}
