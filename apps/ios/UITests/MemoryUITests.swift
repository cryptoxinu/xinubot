import XCTest

/// What the bots know, in the running app: from a bot's page and from its talk, forgotten with Undo, and deleted for good
/// only through the sheet that shows every place.
final class MemoryUITests: DemoCase {
  func testMemoryOfABotForgetsWithUndo() {
    start("talks", ["XINU_OPEN": "bot.poppy"])
    tap("bot.memory")
    tap("memory.fct_nuts")
    picture("memory-open")
    tap("memory.forget")
    see("memory.bring_back")
    tap("memory.undo")
    see("memory.forget")
    isGone("memory.undo")
  }

  func testMemoryOpensFromTheTalkAndTakesWordsByHand() {
    start("talks")
    open("poppy")
    tap("thread.menu")
    tap("thread.memory")
    see("memory.fct_dentist")
    tap("memory.add")
    see("memory.new").typeText("I drink my coffee black.")
    tap("memory.keep")
    see("memory.added")
    seeText("I drink my coffee black.")
  }
}
