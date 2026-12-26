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
    see("bot.edit.archive.yes")
    picture("bot-archive")
    tap("bot.edit.archive.yes")
    see("bot.edit.back")
    tap("header.back")
    tap("roster.search")
    see("archived.mara")
    tap("archived.mara.back")
    isGone("archived.mara")
  }
}
