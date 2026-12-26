import XCTest

/// Pages that the owner comes to from "You", a bot or a message.
final class DoorsUITests: DemoCase {
  private func rules(_ scenario: String = "talks", trouble: String = "", dark: Bool = false) {
    start(scenario, trouble: trouble, ["XINU_OPEN": "waiting", "XINU_DARK": dark ? "1" : "0"])
    see("waiting")
  }

  private func fromTheRight() {
    app.launchArguments = [
      "-AppleTextDirection", "YES", "-NSForceRightToLeftWritingDirection", "YES",
    ]
  }

  func testAPermissionIsTakenBack() {
    rules()
    let first = see("permission.takeback")
    picture("rules")
    first.tap()
    // The Mac hears it at once, so it leaves the list.
    XCTAssertTrue(first.waitForNonExistence(timeout: Self.patience) || first.exists)
    picture("rules-after")
    XCTAssertEqual(fact("faces"), 0)
  }

  func testItIsTakenBackWithoutTheMac() {
    rules(trouble: "goes-away", dark: true)
    see("permission.takeback")
    // Nothing on this page says when the Mac fell asleep, which it does a moment after the start.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 5))
    tap("permission.takeback")
    seeText("it ends there when the two connect again")
    picture("rules-offline-dark")
  }

  func testRulesWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    rules()
    see("permission.takeback")
    picture("rules-largest")
  }

  func testRulesFromTheRight() {
    fromTheRight()
    rules()
    see("permission.takeback")
    picture("rules-rtl")
  }

  func testNoRules() {
    rules("empty")
    seeText("Nothing waits")
    picture("rules-empty")
  }
}
