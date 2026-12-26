import AppKit
import Testing
import XinuFeatures

@testable import XinuMac

/// Rooms in the whole window, with the pointer and the keys. They stand in the suite of the other windows, because only
/// one window at a time may have the size of the letters.
extension WindowTests {
  private func rooms() async throws -> TestWindow {
    let app = try await TestWindow("house")
    try await app.press(on: "roster.rooms")
    #expect(app.desk.spot == .page(.rooms))
    return app
  }

  private func escape(_ app: TestWindow, in sheet: NSWindow? = nil) {
    app.press(TestWindow.escape.0, code: TestWindow.escape.1, in: sheet)
  }

  @Test func aClickSwitchesALampAndALongOneOpensIt() async throws {
    let app = try await rooms()
    let lamp = "tile.Hall light"
    try await app.wait("the lamp is on") { app.says(lamp).contains("On,") }
    try await app.press(on: lamp)
    try await app.wait("the lamp is off") { app.says(lamp).contains("Off") }
    #expect(app.element("part.name") == nil)
    try await app.press(on: lamp, for: .milliseconds(800))
    try await app.wait("it is open") { app.element("part.name") != nil }
    escape(app)
    try await app.wait("it is closed") { app.element("part.name") == nil }
    #expect(app.desk.spot == .page(.rooms), "Escape closes one thing at a time")
    #expect(app.says(lamp).contains("Off"), "a long click switches nothing")
  }

  /// In a talk it opens where the owner looks, and not as a sheet over the window.
  @Test func aThingOnACardOpensUnderItsTile() async throws {
    let app = try await TestWindow("house")
    try await app.press(on: "tile.Big lamp")
    try await app.wait("it is open") { app.element("part.name") != nil }
    #expect(app.window.attachedSheet == nil && app.desk.isInTalk)
    escape(app)
    try await app.wait("it is closed") { app.element("part.name") == nil }
    #expect(app.desk.isInTalk)
  }

  /// No sheet of the Mac can be pulled down, so each has a way out.
  @Test func escapeClosesThePageForANewDevice() async throws {
    let app = try await rooms()
    try await app.press(on: "rooms.add")
    try await app.wait("the page is open") { app.window.attachedSheet != nil }
    let sheet = try #require(app.window.attachedSheet)
    try await app.settle()
    #expect(sheet.frame.height <= 600, "it fits into the smallest window")
    escape(app, in: sheet)
    try await app.wait("the page is closed") { app.window.attachedSheet == nil }
    #expect(app.desk.spot == .page(.rooms))
  }
}
