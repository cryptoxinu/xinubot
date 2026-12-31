import XCTest

/// An earlier assistant comes over: the list is ticked by itself, one tap keeps it, and nothing is typed (L15).
final class ImportUITests: DemoCase {
  private func openList() {
    start("scene.import", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    tap("action.open")
    comesToRest("import.keep")
  }

  func testOneTapKeepsWhatIsTicked() {
    openList()
    XCTAssertEqual(element("import.keep").label, "Keep 4 ticked")
    for kind in [app.textFields, app.textViews, app.secureTextFields, app.searchFields] {
      let fields = kind.allElementsBoundByIndex.filter(\.isHittable)
      XCTAssertEqual(fields.count, 0, "a field to fill in")
    }
    picture("import-list")
    // The older of two lines about the same thing takes the place of the newer one.
    tap("import.line.prp_import_old")
    XCTAssertEqual(element("import.keep").label, "Keep 4 ticked")
    tap("import.keep")
    isGone("import.keep")
    XCTAssertEqual(see("import.kept").label, "3 things are kept.")
    XCTAssertTrue(see("import.conversations.state").label.contains("412 conversations"))
    picture("import-kept")
  }

  /// From the list, and from the page of what is known when the card is long gone. Nothing goes before the signature.
  func testAnImportIsTakenBackFromItsList() {
    openList()
    tap("import.take_back")
    see("purge.goes")
    picture("import-take-back")
    tap("purge.close")
    isGone("purge.close")
  }

  func testAnImportIsTakenBackFromThePageOfWhatIsKnown() {
    start("scene.import", ["XINU_FACTS": "0", "XINU_OPEN": "memory"])
    see("memory")
    goDown(to: "memory.import.take_back")
    picture("import-in-memory")
    tap("memory.import.take_back")
    see("purge.goes")
    tap("purge.close")
    isGone("purge.close")
    tap("memory.import")
    see("import.keep")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    start("scene.import", ["XINU_FACTS": "0", "XINU_OPEN": "poppy"])
    tap("action.open")
    see("import.line.prp_import_tea")
    picture("import-largest")
  }
}
