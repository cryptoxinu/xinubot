import XCTest

/// The page of the rooms and a card with things of the house, with the pointer and the keys.
@MainActor
final class MacRoomsTests: MacCase {
  func testAClickSwitchesALampAndALongOneOpensIt() throws {
    try start("scene.house", at: "bot.poppy")
    try see("roster.rooms").click()
    try see("rooms.add")
    let lamp = try see("tile.Hall light")
    try wait("the lamp is on") { lamp.label.contains("On,") }
    lamp.click()
    try wait("the lamp is off") { lamp.label.contains("Off") }
    XCTAssertFalse(element("part.name").exists)
    lamp.click(forDuration: 0.8, thenDragTo: lamp)
    try see("part.name")
    escape()
    isGone("part.name")
    // Escape closes one thing at a time, so the page is still there.
    XCTAssert(try see("tile.Hall light").label.contains("Off"), "a long click switches nothing")
  }

  /// In a talk it opens where the owner looks, and not as a sheet over the window.
  func testAThingOnACardOpensUnderItsTile() throws {
    try start("scene.house", at: "bot.poppy")
    try see("tile.Big lamp").click()
    try see("part.name")
    XCTAssertEqual(app.sheets.count, 0)
    // As long as it is open, nothing around it is read.
    isGone("composer.text")
    escape()
    isGone("part.name")
    try see("composer.text")
  }

  /// No sheet of the Mac can be pulled down, so each has a way out.
  func testEscapeClosesThePageForANewDevice() throws {
    try start("scene.house", at: "rooms")
    try see("rooms.add").click()
    let sheet = app.sheets.firstMatch
    XCTAssert(sheet.waitForExistence(timeout: Self.patience), "no sheet")
    XCTAssertLessThanOrEqual(sheet.frame.height, 600, "it fits into the smallest window")
    escape()
    try wait("the page is closed") { !sheet.exists }
    try see("tile.Hall light")
  }
}
