import XCTest

/// The owner takes a space along: what is in it, the key once, the signature, and the file (part 5 of L34).
final class ExportUITests: DemoCase {
  func testTheWayToTheFile() {
    start("scene.export")
    tap("roster.you")
    tap("you.export")
    see("export.in")
    seeText("Not in it: what is in the vault")
    picture("export")
    tap("export.make_key")
    see("export.key")
    seeText("Your recovery key opens it too.")
    picture("export-key")
    tap("export.sign")
    see("signing.sheet")
    seeText("Export all of Personal")
    approve()
    see("export.state.ready")
    see("export.key")
    picture("export-ready")
    XCTAssertTrue(see("export.save").isEnabled)
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    start("scene.export", ["XINU_OPEN": "export"])
    comesToRest("export.in")
    picture("export-largest")
    app.swipeUp()
    tap("export.make_key")
    comesToRest("export.key")
    picture("export-key-largest")
  }
}
