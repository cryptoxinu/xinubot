import XCTest

/// The Mac came back from a backup: the owner reads what that changed before their bots can go on (R-564).
final class PutBackUITests: DemoCase {
  func testItIsReadBeforeTheBotsGoOn() {
    start("scene.back")
    see("put_back.time")
    seeText("7 entries of the log came after that and are gone.")
    seeText("1 message may have gone out")
    seeText("2 files did not come back")
    seeText("Sign in again")
    picture("put-back")
    tap("put_back.go_on")
    see("signing.sheet")
    pullDown("signing.sheet")
    isGone("signing.sheet")
    // Nothing was signed, so the bots still wait, and the page can be found again.
    tap("roster.you")
    tap("you.put_back")
    see("put_back.go_on")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    start("scene.back")
    comesToRest("put_back.time")
    picture("put-back-largest")
  }
}
