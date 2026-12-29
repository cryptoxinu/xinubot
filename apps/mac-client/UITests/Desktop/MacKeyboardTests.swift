import XCTest

/// Rule 38 of L35: whoever has no pointer gets everywhere. Nothing in here clicks but
/// for the menu Help, which has no key of its own.
@MainActor
final class MacKeyboardTests: MacCase {
  private typealias Held = XCUIElement.KeyModifierFlags

  private func press(_ key: String, _ held: Held = .command) {
    app.typeKey(key, modifierFlags: held)
  }
  private func press(_ key: XCUIKeyboardKey, _ held: Held = []) {
    app.typeKey(key, modifierFlags: held)
  }

  /// The bots of the sidebar by their place: the pinned ones from the left, then the others from the top.
  private func pins() throws -> [String] {
    try reach().filter { $0.id.hasPrefix("bot.") && $0.id != "bot.menu" }
      .sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }
      .prefix(3).map(\.id)
  }

  func testTheWindow() throws {
    try start("scene.mac.work", at: "bot.poppy")
    try see("composer.text")
    press("j")
    try see("inbox")
    press("2")
    try see("composer.text")
    press("k")
    try see("roster.search.text")
    app.typeText("grocer")
    try wait("the search has the words") {
      try see("roster.search.text").value as? String == "grocer"
    }
    press(.return)
    isGone("roster.search.text")
    XCTAssertFalse(app.staticTexts["grocer"].exists, "what is looked for is never sent")
    press("f")
    try see("find.words")
    app.typeText("basket")
    try see("find.count")
    press("g")
    escape()
    isGone("find")
    app.typeText("h")
    try wait("the composer has the keyboard again") {
      try see("composer.text").value as? String == "h"
    }
  }

  /// The order of the pinned bots without a drag.
  func testTheOrderOfTheBots() throws {
    try start("scene.quiet", at: "bot.poppy")
    try see("bot.poppy")
    try wait("as they were") { try pins() == ["bot.poppy", "bot.mara", "bot.post"] }
    press(.downArrow, [.command, .control])
    try wait("one further") { try pins() == ["bot.mara", "bot.poppy", "bot.post"] }
    press(.upArrow, [.command, .control])
    try wait("and back") { try pins() == ["bot.poppy", "bot.mara", "bot.post"] }
    press("p", [.command, .option])
    try wait("no longer pinned") { try pins().prefix(2) == ["bot.mara", "bot.post"] }
  }

  func testATalkInAWindowOfItsOwn() throws {
    try start("scene.mac.work", at: "bot.mara", "", ["XINU_AROUND": "item"])
    try see("composer.text")
    let before = app.windows.count
    press("n", [.command, .option])
    try wait("it has a window") { app.windows.count == before + 1 }
    press("f")
    try see("find.words")
    app.typeText("basket")
    try see("find.count")
    escape()
    isGone("find")
    press("w")
    try wait("it is closed") { app.windows.count == before }
  }

  func testTheQuickQuestion() throws {
    try start("scene.mac.work", at: "bot.mara", "", ["XINU_AROUND": "item"])
    try see("composer.text")
    try go("around.quick")
    try see("quick")
    app.typeText("What is on today?")
    press(.return)
    try see("quick.space.personal")
    press("1")
    isGone("quick.space.personal")
    press("b")
    try see("quick.bot.poppy")
    escape()
    isGone("quick.bot.poppy")
    press(.return)
    try see("quick.answer")
    press("o", [.command, .shift])
    isGone("quick")
    try see("composer.text")
    // What was not sent is there again.
    try go("around.quick")
    app.typeText("Half a question")
    escape()
    isGone("quick")
    try go("around.quick")
    try wait("the words are there") {
      app.textViews.allElementsBoundByIndex.contains { $0.value as? String == "Half a question" }
    }
  }

  func testThePanelOfTheMenuBar() throws {
    try start("scene.mac.work", at: "bot.poppy", "", ["XINU_AROUND": "item"])
    try see("composer.text")
    try go("around.menu")
    try see("menu")
    // The first row is the first thing that needs the owner. Return leads to it in the window.
    press(.downArrow)
    press(.return)
    isGone("menu")
    try see("panel.close")
    try go("around.menu")
    escape()
    isGone("menu")
  }

  /// The list says what the menus say. It stands in a window of its own.
  func testTheListOfTheKeys() throws {
    try start("scene.mac.work", at: "bot.poppy")
    try see("composer.text")
    app.menuBars.menuBarItems["Help"].menuItems["Keyboard Shortcuts"].click()
    try see("keys")
  }
}
