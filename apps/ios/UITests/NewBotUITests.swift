import XCTest

/// "New bot": from the list of bots to a bot that answers.
final class NewBotUITests: DemoCase {
  private func newBot(_ scenario: String = "talks", trouble: String = "", dark: Bool = false) {
    start(scenario, trouble: trouble, ["XINU_OPEN": "new_bot", "XINU_DARK": dark ? "1" : "0"])
    see("new_bot")
  }

  private func signingControls() -> XCUIElement {
    see("signing.sheet")
    let button = see("signing.approve")
    readsToTheEnd(button)
    let cancel = see("signing.not_now")
    for _ in 0..<3 where !cancel.isHittable { app.swipeUp() }
    XCTAssertEqual(button.label, "Make it")
    XCTAssertEqual(cancel.label, "Cancel")
    XCTAssertTrue(button.isHittable && cancel.isHittable)
    return button
  }

  private func sign() {
    signingControls().tap()
  }

  func testAStarterBecomesABotThatAnswers() {
    start("talks")
    tap("roster.new_bot")
    see("new_bot.research")
    picture("new-bot")
    tap("new_bot.research")
    see("maker.make")
    picture("new-bot-starter")
    tap("maker.make")
    see("signing.sheet")
    picture("new-bot-sign")
    sign()
    see("composer.text")
    picture("new-bot-talk")
    send("Hello")
    // The way back leads to the bots and not to the page that made it.
    tap("header.back")
    see("bot.research")
  }

  func testABotOfTheOwnersOwn() {
    newBot()
    tap("new_bot.own")
    see("maker.next")
    picture("new-bot-look")
    tap("maker.next")
    let name = see("maker.name")
    name.tap()
    name.typeText("Pantry")
    XCTAssertFalse(see("maker.make").isEnabled)
    let job = see("maker.job")
    job.tap()
    job.typeText("Plan dinners for the week")
    picture("new-bot-own")
    tap("maker.make")
    see("signing.sheet")
    XCTAssertEqual(see("new_bot.job").label, "Plan dinners for the week")
    tap("signing.exact")
    picture("new-bot-sign-text")
    sign()
    see("composer.text")
  }

  func testNotNowLeavesTheWishAsItIs() {
    newBot()
    tap("new_bot.research")
    tap("maker.make")
    see("signing.sheet")
    tap("signing.not_now")
    seeText("Not made yet")
    picture("new-bot-not-signed")
    tap("maker.make")
    sign()
    see("composer.text")
  }

  func testANameThatIsInUse() {
    newBot()
    tap("new_bot.research")
    let name = see("maker.name")
    // A touch on a word puts the cursor at the nearer end of it. Right of the word that is always behind it.
    name.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
    name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "Poppy")
    XCTAssertEqual(name.value as? String, "Poppy")
    tap("maker.make")
    see("maker.other_name")
    picture("new-bot-name-in-use")
    tap("maker.other_name")
    tap("maker.make")
    see("signing.sheet")
  }

  func testWithoutTheMac() {
    newBot(trouble: "goes-away", dark: true)
    tap("new_bot.own")
    tap("maker.next")
    see("maker.note")
    XCTAssertFalse(see("maker.make").isEnabled)
    picture("new-bot-offline-dark")
  }

  func testTheSheetInTheDark() {
    newBot(dark: true)
    picture("new-bot-dark")
    tap("new_bot.research")
    tap("maker.make")
    see("signing.sheet")
    picture("new-bot-sign-dark")
  }

  func testWithTheLargestLetters() {
    app.launchArguments = Self.largestText
    newBot()
    picture("new-bot-largest")
    tap("new_bot.research")
    see("maker.name")
    picture("new-bot-starter-largest")
    let make = see("maker.make")
    for _ in 0..<8 where !make.isHittable { app.swipeUp() }
    make.tap()
    see("signing.sheet")
    picture("new-bot-sign-largest")
    _ = signingControls()
    picture("new-bot-sign-controls-largest")
  }

  func testFromTheRight() {
    app.launchArguments = [
      "-AppleTextDirection", "YES", "-NSForceRightToLeftWritingDirection", "YES",
    ]
    newBot()
    picture("new-bot-rtl")
    tap("new_bot.research")
    see("maker.make")
    picture("new-bot-starter-rtl")
  }

  func testTheFirstBotOfAll() {
    start("empty")
    see("roster.new_bot")
    picture("new-bot-none-yet")
    tap("roster.new_bot")
    see("new_bot")
  }
}
