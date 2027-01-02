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

  /// What ran out stands by itself, and one tap asks it again without any signature.
  func testWhatRanOutIsAskedAgain() {
    // What ran out before this phone was there comes with its talk.
    start("scene.quiet", ["XINU_OPEN": "bot.scout"])
    let talk = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Permits")).firstMatch
    XCTAssertTrue(comes(talk), "the talk about the permits")
    talk.tap()
    see("card.approval")
    tap("header.back")
    isGone("composer.text")
    tap("header.back")
    tap("roster.you")
    tap("you.needs")
    see("inbox.expired")
    picture("inbox-expired")
    tap("inbox.ask_again")
    see("inbox.approval")
    isGone("inbox.expired")
    XCTAssertEqual(fact("faces"), 0)
  }
}
