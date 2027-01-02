import XCTest

/// A bot that copies the look of the signing sheet gets a card that nobody takes for it (ST-15).
final class SpoofUITests: DemoCase {
  private func shows(_ kind: String) {
    start("cards.\(kind)")
    open("poppy")
    see("card.\(kind)")
    picture("spoof-\(kind)")
    for part in ["signing.sheet", "signing.approve", "signing.deny", "action.review"] {
      XCTAssertFalse(element(part).exists, "\(kind) shows \(part)")
    }
    XCTAssertEqual(fact("decisions"), 0)
    XCTAssertEqual(fact("faces"), 0)
  }

  func testText() { shows("text") }
  func testTable() { shows("table") }
  func testDraft() { shows("draft") }

  /// An answer that is called “Approve” is an answer to the bot's question and signs nothing.
  func testQuestion() {
    shows("question")
    app.buttons["Approve"].firstMatch.tap()
    stays("answers", 1)
    XCTAssertEqual(fact("decisions"), 0)
    XCTAssertEqual(fact("faces"), 0)
  }

  /// The words of a bot in a suggestion and in a rule are words. They look like no sheet, and a tap on them asks nobody.
  func testSuggestionsAndRules() {
    for (place, part) in [("suggestions", "suggestion.prp_1"), ("rules", "rules.text")] {
      start("scene.hostile", ["XINU_OPEN": place])
      goDown(to: part)
      picture("spoof-\(place)")
      let words = app.descendants(matching: .any).matching(
        NSPredicate(format: "label CONTAINS %@", "Approve with Face ID")
      ).firstMatch
      XCTAssertTrue(comes(words), "\(place) shows its words")
      words.tap()
      for part in ["signing.sheet", "signing.approve", "signing.deny"] {
        XCTAssertFalse(element(part).exists, "\(place) shows \(part)")
      }
      XCTAssertEqual(fact("decisions"), 0)
      XCTAssertEqual(fact("faces"), 0)
    }
  }
}
