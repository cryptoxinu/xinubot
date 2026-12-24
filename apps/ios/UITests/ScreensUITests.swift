import XCTest

/// Walks through every screen once, keeps a picture of each and lets the system look for what assistive technology
/// cannot use.
final class ScreensUITests: DemoCase {
  private var isDark = false
  private var size = ""
  private static let largest = "UICTContentSizeCategoryAccessibilityXXXL"

  private func shot(_ name: String) {
    picture("\(isDark ? "dark" : "light")\(size)-\(name)")
  }

  private func begin(
    _ scenario: String, trouble: String = "", pace: Int = 40, _ more: [String: String] = [:]
  ) {
    app.launchArguments = size.isEmpty ? [] : ["-UIPreferredContentSizeCategoryName", Self.largest]
    start(
      scenario, trouble: trouble, pace: pace,
      ["XINU_FACTS": "0", "XINU_DARK": isDark ? "1" : "0"].merging(more) { $1 })
  }

  private func talks() {
    begin("talks")
    see("bot.poppy")
    shot("bots")
    open("poppy")
    shot("approval")
    tap("action.review")
    see("signing.sheet")
    shot("signing")
    tap("signing.scroll")
    tap("signing.choice.always")
    element("signing.sheet").swipeUp(velocity: .fast)
    shot("signing-always")
    tap("signing.close")
    back()
    open("post")
    shot("draft")
    app.buttons["Open full screen"].firstMatch.tap()
    see("draft.text")
    shot("draft-edit")
    tap("card.done")
    back()
  }

  private func reading() {
    begin("talks", pace: 300)
    see("bot.poppy")
    for bot in ["atlas", "ledger", "scout"] {
      open(bot)
      shot(bot)
      back()
    }
    open("ledger")
    write("Which train should I take?")
    shot("typing")
    tap("composer.send")
    see("composer.stop")
    seeText("Take the")
    shot("streaming")
  }

  private func edges() {
    begin("unpaired")
    see("welcome.pair")
    shot("welcome")
    tap("welcome.pair")
    see("pairing.scan")
    shot("pairing-scan")
    tap("demo.code")
    see("pairing.digits")
    shot("pairing-digits")
    app.terminate()
    begin("talks", ["XINU_OWNER": "no"])
    see("lock.unlock")
    shot("lock")
    app.terminate()
    begin("talks", trouble: "no-internet,other-face")
    see("link.banner")
    shot("no-internet")
    app.terminate()
    begin("talks", trouble: "no-way")
    seeText("Cannot reach your bot’s computer")
    shot("no-way")
    app.terminate()
    begin("empty")
    see("roster")
    shot("empty")
  }

  private func back() { app.navigationBars.buttons.firstMatch.tap() }

  func testTalksLight() { talks() }
  func testTalksDark() {
    isDark = true
    talks()
  }
  func testTalksLargest() {
    size = "-largest"
    talks()
  }
  func testReadingLight() { reading() }
  func testReadingDark() {
    isDark = true
    reading()
  }
  func testEdgesLight() { edges() }
  func testEdgesDark() {
    isDark = true
    edges()
  }
}
