import XCTest

/// Sound stays in memory. The app itself looks through all of its container after each way in which a turn can end. The
/// microphone of the demo is an invented one: what the real one does is on `evals/live/speech-check.md`, and
/// `BannedApiTests` finds whatever could write its sound to a file.
final class NoAudioOnDiskTests: DemoCase {
  private let store = "sound-\(UUID().uuidString)"

  private func talk() {
    start("talks", ["XINU_HEARS": "The boat at noon", "XINU_STORE": store])
    open("post")
    see("composer.talk")
  }
  private func hasNoSound(_ line: UInt = #line) {
    wait(for: "files", 0, line, >)
    stays("sounds", 0, line)
  }

  func testAfterATurnThatWasSentOrTakenBack() {
    talk()
    tap("composer.talk")
    seeText("Listening")
    hasNoSound()
    tap("composer.talk")
    tap("composer.send")
    seeText("Noted: The boat at noon")
    hasNoSound()
    tap("composer.talk")
    tap("composer.talk.cancel")
    isGone("composer.talk.cancel")
    hasNoSound()
  }

  func testAfterTheAppWentAwayAndAfterACrash() {
    talk()
    tap("composer.talk")
    seeText("Listening")
    XCUIDevice.shared.press(.home)
    app.activate()
    hasNoSound()
    app.terminate()

    talk()
    tap("composer.talk")
    seeText("Listening")
    app.terminate()
    talk()
    hasNoSound()
    XCTAssertEqual(fact("messages"), 0, "nothing was sent by itself")
  }
}
