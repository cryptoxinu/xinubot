import XCTest

/// Who a bot is, changed in the running app.
final class BotUITests: DemoCase {
  func testABotIsChangedFromItsPage() {
    start("scene.quiet", ["XINU_OPEN": "bot.mara"])
    tap("bot.change")
    see("bot.edit.name")
    see("bot.edit.text")
    picture("bot-edit")
    tap("bot.edit.name")
    app.typeText("na")
    tap("file.save")
    see("file.saved")
  }

  func testAnArchivedBotIsFoundAndComesBack() {
    start("scene.quiet", ["XINU_OPEN": "edit.mara"])
    tap("bot.edit.archive")
    // The question comes up to where it can be read and answered.
    comesToRest("bot.edit.archive.yes")
    XCTAssertTrue(element("bot.edit.archive.yes").isHittable)
    picture("bot-archive")
    tap("bot.edit.archive.yes")
    see("bot.edit.back")
    tap("header.back")
    tap("roster.search")
    // The list gives way to the search with a movement, and the keyboard comes.
    comesToRest("archived.mara.back")
    tap("archived.mara.back")
    isGone("archived.mara")
  }
}
