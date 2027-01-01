import XCTest

/// Start, stop, cancel and send by name and by one touch each, as VoiceOver and Voice Control use them, with the usual
/// and with the largest letters.
final class TalkAccessibilityTests: DemoCase {
  /// In a talk without cards: the draft in the talk of Post has a “Send” of its own.
  private func talk(_ letters: [String]) {
    app.launchArguments = letters
    start("talks", ["XINU_HEARS": "The boat at noon", "XINU_OPEN": "scout"])
    see("composer.text")
  }

  /// What a person says to Voice Control is what stands here, and there is one such thing.
  private func use(_ name: String, _ line: UInt = #line) {
    let button = app.buttons.matching(NSPredicate(format: "label == %@", name))
    XCTAssertTrue(comes(button.firstMatch), "no “\(name)”", line: line)
    XCTAssertEqual(button.count, 1, "“\(name)” is not the only one", line: line)
    XCTAssertTrue(button.firstMatch.isHittable, "“\(name)” cannot be reached", line: line)
    button.firstMatch.tap()
  }

  private func aWholeTurn() throws {
    use("Talk")
    seeText("Listening")
    XCTAssertEqual(see("composer.talk").label, "Stop talking")
    // Of the rest of the page `AccessibilityUITests` takes care.
    try app.performAccessibilityAudit(for: [
      .dynamicType, .hitRegion, .sufficientElementDescription, .textClipped,
    ]) { issue in issue.element?.identifier.hasPrefix("composer.talk") != true }
    use("Cancel")
    isGone("composer.talk.cancel")
    use("Talk")
    seeText("Listening")
    use("Stop talking")
    use("Send")
    seeText("Noted: The boat at noon")
  }

  func testAWholeTurnWithTheUsualLetters() throws {
    talk([])
    try aWholeTurn()
  }

  func testAWholeTurnWithTheLargestLetters() throws {
    talk(Self.largestText)
    try aWholeTurn()
    picture("talk-largest")
  }
}
