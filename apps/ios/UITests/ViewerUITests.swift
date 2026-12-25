import XCTest

/// What a bot sends is seen in the talk, and as large as the screen after a tap.
final class ViewerUITests: DemoCase {
  private var pictures: XCUIElementQuery {
    app.descendants(matching: .any).matching(identifier: "picture")
  }

  /// The viewer of the system puts its bars away by itself after a moment, and a tap brings them back.
  private func comesWithBars(_ name: String) -> Bool {
    let bar = app.navigationBars[name]
    for _ in 0..<8 where !bar.waitForExistence(timeout: 3) {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
    return bar.exists
  }

  func testPicturesAreSeenAndOpened() {
    start("scene.pictures")
    open("poppy")
    let one = pictures.firstMatch
    XCTAssertTrue(comes(one))
    // A drawing with a program in it is a name and nothing more.
    seeText("Chart")
    XCTAssertFalse(app.descendants(matching: .any)["Picture: Chart.svg"].exists)
    let cover = app.descendants(matching: .any)["Picture: Cover 2.jpg"].firstMatch
    XCTAssertTrue(comes(cover))
    XCTAssertLessThanOrEqual(cover.frame.height, 261)
    cover.tap()
    see("QLPreviewControllerView")
    XCTAssertTrue(comesWithBars("Cover 2"))
    // The next one of the same row.
    app.swipeLeft()
    XCTAssertTrue(comesWithBars("Cover 3"))
    app.navigationBars["Cover 3"].buttons.firstMatch.tap()
    isGone("QLPreviewControllerView")
  }

  func testAPictureOffersWhatCanBeDoneWithIt() {
    start("scene.pictures")
    open("poppy")
    let cover = app.descendants(matching: .any)["Picture: Cover 2.jpg"].firstMatch
    XCTAssertTrue(comes(cover))
    cover.press(forDuration: 1.2)
    for entry in ["Save to Photos", "Save as a file", "Copy"] {
      XCTAssertTrue(comes(app.buttons[entry].firstMatch), "no “\(entry)”")
    }
  }
}
