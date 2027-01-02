import XCTest

/// Talking on the Mac with the keyboard alone. The microphone of the demo hears the words of `XINU_HEARS`, and no test
/// reaches the real one.
@MainActor
final class TalkMacUITests: MacCase {
  private func talk() throws {
    try start("talks", at: "bot.poppy", "", ["XINU_HEARS": "The boat at noon"])
    try see("composer.talk")
  }
  private func startOrStop() { app.typeKey("t", modifierFlags: [.shift, .command]) }

  func testTheShortcutStartsAndStopsAndTheWordsWaitInTheField() throws {
    try talk()
    startOrStop()
    try see("composer.talk.cancel")
    startOrStop()
    isGone("composer.talk.cancel")
    try see("composer.send")
    XCTAssertEqual(try see("composer.text").value as? String, "The boat at noon")
  }

  func testEscapeTakesTheWordsBack() throws {
    try talk()
    startOrStop()
    try see("composer.talk.cancel")
    escape()
    isGone("composer.talk.cancel")
    XCTAssertNotEqual(try see("composer.text").value as? String, "The boat at noon")
  }

  func testWithoutAMicrophoneThereIsNoButton() throws {
    try start("talks", at: "bot.poppy")
    try see("composer.text")
    XCTAssertFalse(element("composer.talk").exists)
  }
}
