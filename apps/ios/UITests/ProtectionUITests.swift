import XCTest

/// Wiping, locking and the rule that nothing loads from outside (rules 26 to 29).
final class ProtectionUITests: DemoCase {
  /// Without the demo it is the app that ships, and it knows no Mac yet.
  func testTheAppItselfStartsAndPairs() {
    app.launch()
    see("welcome.pair")
    XCTAssertFalse(element("demo.facts").exists)
    tap("welcome.pair")
    see("pairing.scan")
  }

  func testARefusedCameraSaysWhatHelps() {
    app.resetAuthorizationStatus(for: .camera)
    app.launch()
    tap("welcome.pair")
    // The refusal is the first button of the system's question, in every language.
    let question = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: Self.patience))
    question.buttons.firstMatch.tap()
    let settings = see("camera.settings")
    XCTAssertTrue(settings.isHittable)
    XCTAssertEqual(settings.label, "Open Settings")
    // The page is still the one for the code, so nothing takes it for another.
    see("pairing.scan")
    picture("camera refused")
  }

  func testASignedRevocationWipes() {
    start("talks")
    open("poppy")
    send("revoke")
    see("welcome.revoked")
    wait(for: "keys", 0)
    XCTAssertFalse(element("bot.poppy").exists)
  }

  /// Anybody can write "revoked". Without the signature only the link ends (ST-02).
  func testAnUnsignedRevocationOnlyStopsTheLink() {
    start("talks")
    open("poppy")
    send("revoke unsigned")
    see("link.banner")
    XCTAssertEqual(fact("keys"), 1)
    XCTAssertFalse(element("welcome.revoked").exists)
    seeText("Friday evening is free")
  }

  func testNothingIsDrawnBeforeTheOwnerIsThere() {
    start("talks", ["XINU_OWNER": "no"])
    see("lock.unlock")
    XCTAssertFalse(element("bot.poppy").exists)
    tap("lock.unlock")
    see("lock.unlock")
    XCTAssertFalse(element("bot.poppy").exists)
  }

  func testAMomentAwayNeedsNoFace() {
    start("talks")
    see("bot.poppy")
    XCUIDevice.shared.press(.home)
    app.activate()
    // While the system opens the app from the home screen, it keeps every touch for itself.
    comesToRest("bot.poppy")
    open("poppy")
  }

  func testALinkShowsWhereItGoesAndAsks() {
    start("talks")
    open("poppy")
    app.links["house rules"].firstMatch.tap()
    see("link.open")
    seeText("https://pension-alder.example/rules")
    XCTAssertEqual(fact("links"), 0)
    tap("link.open")
    wait(for: "links", 1)
  }

  func testTricksLoadNothing() {
    start("cards.text")
    open("poppy")
    see("card.text")
    XCTAssertEqual(app.webViews.count, 0)
    stays("links", 0)
  }
}
