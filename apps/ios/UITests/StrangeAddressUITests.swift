import XCTest

/// Nobody comes to a signature past an address whose letters can pass for others.
final class StrangeAddressUITests: DemoCase {
  private func stops() {
    start("scene.strange")
    open("poppy")
    tap("action.review")
    see("lookalike")
    XCTAssertFalse(element("signing.approve").exists)
  }

  func testTheWarningComesFirst() {
    stops()
    picture("strange")
    tap("lookalike.insist")
    see("signing.sheet")
    picture("strange-signing")
    approve()
    stays("decisions", 1)
    XCTAssertEqual(fact("grants"), 0)
  }

  func testNotNowSignsNothing() {
    app.launchArguments = Self.largestText
    stops()
    picture("strange-largest")
    tap("lookalike.close")
    isGone("lookalike")
    XCTAssertEqual(fact("faces"), 0)
  }

  func testInTheDarkAndFromTheRight() {
    app.launchArguments = [
      "-AppleTextDirection", "YES", "-NSForceRightToLeftWritingDirection", "YES",
    ]
    start("scene.strange", ["XINU_DARK": "1"])
    open("poppy")
    tap("action.review")
    see("lookalike")
    picture("strange-dark-rtl")
  }
}
