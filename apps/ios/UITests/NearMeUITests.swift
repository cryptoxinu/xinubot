import XCTest

/// The page "Near me" with a finger (R-589): allowed with one signature, and taken back. Each step keeps a picture.
final class NearMeUITests: DemoCase {
  private func allowsAndTakesBack(_ look: String, _ arguments: [String] = []) {
    app.launchArguments = arguments
    start(
      "talks",
      ["XINU_FACTS": "0", "XINU_OPEN": "near_me", "XINU_DARK": look == "dark" ? "1" : "0"])
    comesToRest("near_me.allow")
    picture("\(look)-near-me-off")
    tap("near_me.allow")
    see("signing.sheet")
    picture("\(look)-near-me-signing")
    approve()
    comesToRest("near_me.off")
    seeText("This phone may say roughly where you are")
    picture("\(look)-near-me-on")
    tap("near_me.off")
    comesToRest("near_me.allow")
    isGone("near_me.off")
  }

  func testAllowsAndTakesBackLight() { allowsAndTakesBack("light") }
  func testAllowsAndTakesBackDark() { allowsAndTakesBack("dark") }
  func testAllowsAndTakesBackLargest() { allowsAndTakesBack("largest", Self.largestText) }
}
