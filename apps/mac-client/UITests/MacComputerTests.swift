import XCTest

/// The bot's own Mac in the view of the Mac app, in each state that the daemon tells of (L60b).
final class MacComputerTests: MacCase {
  private func says(_ words: String) -> XCUIElement {
    app.staticTexts.containing(
      NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", words, words)
    ).firstMatch
  }

  func testEachStateIsSaidInPlainWords() throws {
    let states: [(kind: String, words: String, canWake: Bool)] = [
      ("off", "Asleep", true),
      ("starting", "Up to 60 seconds.", false),
      ("busy", "Your Mac has other large work to do right now.", true),
      ("failed", "It did not start, or it stopped by itself.", true),
      ("no_view", "Xinu Bot on your Mac cannot show this computer yet.", true),
    ]
    for state in states {
      try start("scene.computer.mac.\(state.kind)", at: "computers")
      try see("computers.cmp_mac_personal").click()
      if state.canWake { try see("computer.wake") }
      try wait("\(state.kind): “\(state.words)”") { says(state.words).exists }
      if !state.canWake { isGone("computer.wake") }
    }
  }

  func testItIsAwakeAndIsTriedAgainWhenItWasNot() throws {
    try start("scene.computer.mac.awake", at: "computers")
    try see("computers.cmp_mac_personal").click()
    try see("computer.picture")
    try start("scene.computer.mac.no_view", at: "computers")
    try see("computers.cmp_mac_personal").click()
    try see("computer.wake").click()
    isGone("computer.wake")
    try see("computer.picture")
  }
}
