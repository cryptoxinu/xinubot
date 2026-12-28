import XCTest

/// Something from another app waits, and the owner says who gets it.
final class SharedUITests: DemoCase {
  private func sends(_ name: String, isDark: Bool = false, isLargest: Bool = false) {
    app.launchArguments = isLargest ? Self.largestText : []
    start("talks", ["XINU_SHARED": "1", "XINU_FACTS": "0", "XINU_DARK": isDark ? "1" : "0"])
    comesToRest("shared.item")
    picture("\(name)-shared")
    if isLargest {
      app.swipeUp()
      app.swipeUp()
      comesToRest("shared.send")
      picture("\(name)-shared-foot")
      return
    }
    tap("shared.bot.atlas")
    XCTAssertTrue(see("shared.send").label.contains("Atlas"))
    tap("shared.send")
    // The first photo of all is asked about, and only the second tap sends.
    comesToRest("shared.photo")
    picture("\(name)-shared-asks")
    tap("shared.send")
    isGone("shared.send")
    see("composer.text")
    seeText("Can we go here on Saturday?")
    picture("\(name)-shared-sent")
  }

  func testLight() { sends("light") }
  func testDark() { sends("dark", isDark: true) }
  func testLargest() { sends("light-largest", isLargest: true) }
}
