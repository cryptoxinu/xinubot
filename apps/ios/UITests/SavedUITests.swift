import XCTest

/// What went from a message to the vault, and the way back.
final class SavedUITests: DemoCase {
  private let number = "4111 1111"

  func testUndoShowsTheWordsAgain() {
    start("scene.saved", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    let chip = see("saved.card")
    picture("saved")
    chip.tap()
    let undo = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Undo save'")).firstMatch
    XCTAssertTrue(comes(undo))
    picture("saved-menu")
    undo.tap()
    isGone("saved.card")
    seeText(number)
  }

  func testEachThingFromAFileHasItsWayBack() {
    start("scene.saved", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    see("saved.undo")
    for _ in 0..<2 { tap("saved.undo") }
    isGone("saved.undo")
  }

  func testTheLargestLetters() {
    app.launchArguments = Self.largestText
    start("scene.saved", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    see("saved.undo")
    picture("largest-saved")
    XCTAssertTrue(element("saved.undo").isHittable)
  }
}
