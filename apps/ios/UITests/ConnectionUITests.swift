import XCTest

/// The page "Connection" under "This Mac", and the one for a relay of one's own (R-353, R-363).
final class ConnectionUITests: DemoCase {
  func testTheChoiceIsMadeAndShownWhereThePageOpens() {
    start("talks", ["XINU_OPEN": "mac"])
    see("mac.connection")
    seeText("Automatic")
    tap("mac.connection")
    see("connection.way")
    seeText("3.2 of 20 GB this month")
    let ours = see("connection.own")
    XCTAssertFalse(ours.isSelected)
    ours.tap()
    XCTAssertTrue(ours.wait(for: \.isSelected, toEqual: true, timeout: Self.patience))
    XCTAssertFalse(element("connection.problem").exists)
    tap("header.back")
    seeText("Our relay only")
  }

  /// A relay learns who connects and when, so a new address needs the owner's face.
  func testAnAddressIsCheckedAndSigned() {
    start("talks", ["XINU_OPEN": "relay"])
    let entry = see("relay.address")
    XCTAssertFalse(see("relay.save").isEnabled, "nothing is new yet")
    // The key for HOST_KEYS is there as well when a relay is in use: a restored Mac has a new one.
    see("relay.copy")
    entry.tap()
    entry.typeText("x y")
    see("relay.problem")
    XCTAssertFalse(element("relay.save").isEnabled)
    tap("relay.remove")
    see("signing.sheet")
    approve()
    seeText("A relay of your own")
    see("relay.steps")
  }

  private func pictures(_ look: String, dark: Bool = false, _ arguments: [String] = []) {
    for page in ["connection", "relay"] {
      app.launchArguments = arguments
      start(
        "talks", ["XINU_OPEN": page, "XINU_FACTS": "0", "XINU_DARK": dark ? "1" : "0"])
      see(page == "relay" ? "relay.address" : "connection.way")
      picture("\(look)-\(page)")
      app.swipeUp()
      picture("\(look)-\(page)-below")
      app.terminate()
    }
  }

  func testPicturesLight() { pictures("light") }
  func testPicturesDark() { pictures("dark", dark: true) }
  func testPicturesLargest() { pictures("light-largest", Self.largestText) }
}
