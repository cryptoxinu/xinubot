import XCTest

/// The microphone of the demo hears the words of `XINU_HEARS`. No test reaches the real one.
final class TalkUITests: DemoCase {
  func testHeldAndLetGoTheWordsWaitInTheField() {
    start("talks", ["XINU_HEARS": "The boat at noon"])
    open("post")
    see("composer.talk").press(forDuration: 1)
    see("composer.send")
    XCTAssertEqual(see("composer.text").value as? String, "The boat at noon")
    XCTAssertEqual(fact("messages"), 0)
    tap("composer.send")
    seeText("Noted: The boat at noon")
    tap("composer.talk.never")
    isGone("composer.talk.never")
  }

  func testTappedItListensUntilItIsTappedAgain() {
    start("talks", ["XINU_HEARS": "The boat at noon"])
    open("post")
    tap("composer.talk")
    seeText("Listening")
    tap("composer.talk.cancel")
    isGone("composer.talk.cancel")
    XCTAssertNotEqual(see("composer.text").value as? String, "The boat at noon")
    tap("composer.talk")
    seeText("Listening")
    tap("composer.talk")
    see("composer.send")
  }

  func testNobodyListensWhileAPageLiesOverTheField() {
    start("talks", ["XINU_HEARS": "The boat at noon"])
    open("post")
    tap("composer.talk")
    seeText("Listening")
    tap("thread.menu")
    tap("thread.talking")
    tap("talking.done")
    isGone("composer.talk.cancel")
    see("composer.send")
    XCTAssertEqual(see("composer.text").value as? String, "The boat at noon")
    XCTAssertEqual(fact("messages"), 0)
  }

  func testTheSettingsAreOneSentence() {
    start("talks", ["XINU_HEARS": "The boat at noon"])
    open("post")
    tap("thread.menu")
    tap("thread.talking")
    see("talking.when")
    see("talking.voice")
    tap("talking.done")
    isGone("talking.when")
  }

  func testWithoutAMicrophoneThereIsNoButton() {
    start("talks")
    open("post")
    XCTAssertFalse(element("composer.talk").exists)
  }
}
