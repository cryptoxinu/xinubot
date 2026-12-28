import XCTest

/// Talking with the keyboard alone, and what VoiceOver is told of it.
@MainActor
final class TalkAccessibilityTests: MacCase {
  private func aWholeTurn(_ size: String) throws {
    try start(
      "talks", at: "bot.poppy", "", ["XINU_HEARS": "The boat at noon", "XINU_TEXT": size])
    XCTAssertEqual(try see("composer.talk").label, "Talk")
    app.typeKey("t", modifierFlags: [.shift, .command])
    try wait("it listens") { try see("composer.talk").label == "Stop talking" }
    // Each thing that acts has a name and is large enough to be hit.
    for part in try reach() where part.acts && part.id.hasPrefix("composer.") {
      XCTAssertFalse(part.words.isEmpty, "no name: \(part)")
      XCTAssertFalse(!part.isWritten && part.isSmall, "too small: \(part)")
    }
    escape()
    isGone("composer.talk.cancel")
    XCTAssertEqual(try see("composer.talk").label, "Talk")

    // Return ends the listening first, and only the next one sends.
    app.typeKey("t", modifierFlags: [.shift, .command])
    try see("composer.talk.cancel")
    let field = try see("composer.text")
    app.typeKey(.return, modifierFlags: [])
    try wait("the words are in the field") { field.value as? String == "The boat at noon" }
    try see("composer.send")
    app.typeKey(.return, modifierFlags: [])
    let answer = app.staticTexts.containing(
      NSPredicate(
        format: "label CONTAINS %@ OR value CONTAINS %@", "Noted: The boat", "Noted: The boat"))
    try wait("it was sent") { answer.count > 0 }
  }

  func testAWholeTurnWithTheKeyboardAlone() throws { try aWholeTurn("1") }
  func testAWholeTurnWithTheLargestLetters() throws { try aWholeTurn("2") }

  /// The button takes the focus of the keyboard, and the space bar is its tap.
  func testTheSpaceBarIsATapOnTheButton() throws {
    try start("talks", at: "bot.poppy", "", ["XINU_HEARS": "The boat at noon"])
    let button = try see("composer.talk")
    button.click()
    try see("composer.talk.cancel")
    app.typeKey(" ", modifierFlags: [])
    try see("composer.send")
    XCTAssertEqual(try see("composer.text").value as? String, "The boat at noon")
  }
}
