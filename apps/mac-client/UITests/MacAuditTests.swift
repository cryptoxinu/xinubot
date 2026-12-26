import XCTest

/// The system looks at the pages of the window for what assistive technology cannot use: missing names, weak contrast,
/// things that do nothing or that nothing holds. Only a computer without a person before it runs this: it takes the screen.
@MainActor
final class MacAuditTests: XCTestCase {
  private struct Page {
    let scene: String
    let place: String
    var layer = ""
    /// Something that is there once the page is.
    let part: String
  }

  private static let pages = [
    Page(scene: "scene.mac.talk", place: "bot.poppy", part: "composer.text"),
    Page(scene: "scene.mac.work", place: "bot.poppy", layer: "computer", part: "panel.close"),
    Page(scene: "scene.mac.work", place: "bot.mara", layer: "sign", part: "signing.approve"),
    Page(scene: "scene.mac.draft", place: "bot.post", layer: "card", part: "panel.close"),
    Page(scene: "scene.mac.choice", place: "bot.poppy", part: "composer.text"),
    Page(scene: "scene.mac.work", place: "inbox", part: "header.sidebar"),
    Page(scene: "scene.mac.work", place: "you", part: "header.sidebar"),
    Page(scene: "scene.house", place: "rooms", part: "tile.Hall light"),
  ]

  override func setUp() async throws { continueAfterFailure = true }

  func testInLight() throws { try audit(["XINU_DARK": "0"]) }
  func testInDark() throws { try audit(["XINU_DARK": "1"], for: .contrast) }
  func testWithLargeLetters() throws { try audit(["XINU_DARK": "0", "XINU_TEXT": "2"]) }

  func testWithMoreContrast() throws {
    for dark in ["0", "1"] {
      try audit(["XINU_DARK": dark, "XINU_CONTRAST": "1"], for: .contrast)
    }
  }

  private func audit(
    _ look: [String: String], for types: XCUIAccessibilityAuditType = .all
  ) throws {
    for page in Self.pages {
      let app = XCUIApplication()
      app.launchEnvironment = look.merging([
        "XINU_DEMO": page.scene, "XINU_PLACE": page.place, "XINU_LAYER": page.layer,
        "XINU_STILL": "1",
      ]) { $1 }
      app.launch()
      let name = "\(page.place) \(page.layer) \(look.sorted { $0.key < $1.key }.map(\.value))"
      let part = app.descendants(matching: .any)[page.part].firstMatch
      guard part.waitForExistence(timeout: 30) else {
        XCTFail("\(name): there is no \(page.part)")
        continue
      }
      // A page comes in with a movement, and half-clear words have no contrast yet.
      Thread.sleep(forTimeInterval: 1.5)
      try app.performAccessibilityAudit(for: types) { issue in
        guard let element = issue.element else { return true }
        // What cannot be used now is drawn paler on purpose. A letter alone is a mark that VoiceOver passes over.
        if issue.auditType == .contrast, !element.isEnabled || element.label.count == 1 {
          return true
        }
        XCTFail(
          "\(name): \(issue.compactDescription): \(element.elementType.rawValue) "
            + "“\(element.label.prefix(60))” \(element.identifier) \(element.frame)")
        return true
      }
      app.terminate()
    }
  }
}
