import XCTest

/// The page of the rooms and a card with things of the house, with the pointer and the keys.
@MainActor
final class MacRoomsTests: MacCase {
  func testAClickSwitchesALampAndALongOneOpensIt() {
    start("scene.house", at: "rooms")
    let lamp = see("tile.Hall light")
    wait("the lamp is on") { lamp.label.contains("On,") }
    lamp.click()
    wait("the lamp is off") { lamp.label.contains("Off") }
    XCTAssertFalse(element("part.name").exists)
    lamp.click(forDuration: 0.8, thenDragTo: lamp)
    see("part.name")
    escape()
    isGone("part.name")
    // Escape closes one thing at a time, so the page is still there.
    XCTAssert(see("tile.Hall light").label.contains("Off"), "a long click switches nothing")
  }

  /// In a talk it opens where the owner looks, and not as a sheet over the window.
  func testAThingOnACardOpensUnderItsTile() {
    start("scene.house", at: "bot.poppy")
    see("tile.Big lamp").click()
    see("part.name")
    XCTAssertEqual(app.sheets.count, 0)
    see("composer.text")
    escape()
    isGone("part.name")
    see("composer.text")
  }

  /// No sheet of the Mac can be pulled down, so each has a way out.
  func testEscapeClosesThePageForANewDevice() {
    start("scene.house", at: "rooms")
    see("rooms.add").click()
    let sheet = app.sheets.firstMatch
    XCTAssert(sheet.waitForExistence(timeout: Self.patience), "no sheet")
    XCTAssertLessThanOrEqual(sheet.frame.height, 600, "it fits into the smallest window")
    escape()
    wait("the page is closed") { !sheet.exists }
    see("tile.Hall light")
  }
}
