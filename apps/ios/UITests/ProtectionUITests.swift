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

  func testASignedRevocationWipes() {
    start("talks")
    open("sage")
    send("revoke")
    see("welcome.revoked")
    wait(for: "keys", 0)
    XCTAssertFalse(element("bot.sage").exists)
  }

  /// Anybody can write "revoked". Without the signature only the link ends (ST-02).
  func testAnUnsignedRevocationOnlyStopsTheLink() {
    start("talks")
    open("sage")
    send("revoke unsigned")
    see("link.banner")
    XCTAssertEqual(fact("keys"), 1)
    XCTAssertFalse(element("welcome.revoked").exists)
    seeText("Friday evening is free")
  }

  func testNothingIsDrawnBeforeTheOwnerIsThere() {
    start("talks", ["XINU_OWNER": "no"])
    see("lock.unlock")
    XCTAssertFalse(element("bot.sage").exists)
    tap("lock.unlock")
    see("lock.unlock")
    XCTAssertFalse(element("bot.sage").exists)
  }

  func testAMomentAwayNeedsNoFace() {
    start("talks")
    see("bot.sage")
    XCUIDevice.shared.press(.home)
    app.activate()
    // While the system opens the app from the home screen, it keeps every touch for itself.
    comesToRest("bot.sage")
    open("sage")
  }

  func testALinkShowsWhereItGoesAndAsks() {
    start("talks")
    open("sage")
    app.links["house rules"].firstMatch.tap()
    see("link.open")
    seeText("https://pension-alder.example/rules")
    XCTAssertEqual(fact("links"), 0)
    tap("link.open")
    wait(for: "links", 1)
  }

  func testTricksLoadNothing() {
    start("cards.text")
    open("sage")
    see("card.text")
    XCTAssertEqual(app.webViews.count, 0)
    stays("links", 0)
  }
}
