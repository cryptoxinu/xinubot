import XCTest

/// What waits for a yes and stands in no talk, in the running app.
final class SuggestionUITests: DemoCase {
  func testAnAnswerCanBeTakenBack() {
    start("scene.suggestions", ["XINU_OPEN": "inbox"])
    tap("inbox.suggestions")
    see("suggestion.prp_1")
    picture("suggestions")
    app.buttons.matching(identifier: "suggestion.keep").firstMatch.tap()
    tap("suggestion.undo")
    isGone("suggestion.undo")
    app.buttons.matching(identifier: "suggestion.decline").firstMatch.tap()
    see("suggestion.undo")
    // It is sent when the time is over, and then the card is gone.
    isGone("suggestion.prp_1")
  }
}
