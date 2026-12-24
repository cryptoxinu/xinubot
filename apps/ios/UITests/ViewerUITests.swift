import XCTest

/// What a bot sends is seen in the talk, and as large as the screen after a tap.
final class ViewerUITests: DemoCase {
  private var pictures: XCUIElementQuery {
    app.descendants(matching: .any).matching(identifier: "picture")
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
    let bar = app.navigationBars.containing(NSPredicate(format: "identifier CONTAINS 'Cover 2'"))
    XCTAssertTrue(comes(app.buttons["Done"].firstMatch) || comes(bar.firstMatch))
    // The next one of the same row.
    app.swipeLeft()
    let next = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'Cover 3' OR identifier CONTAINS 'Cover 3'")
    ).firstMatch
    XCTAssertTrue(comes(next))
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
