import XCTest

/// The card of the real alarms on the page of this device (R-641).
final class AlarmUITests: DemoCase {
  private func pictures(_ look: String, dark: Bool = false, _ arguments: [String] = []) {
    app.launchArguments = arguments
    start(
      "talks", ["XINU_OPEN": "device", "XINU_FACTS": "0", "XINU_DARK": dark ? "1" : "0"])
    see("alarms")
    picture("\(look)-device")
    for part in 1...(arguments.isEmpty ? 1 : 4) {
      app.swipeUp()
      picture("\(look)-device-below-\(part)")
    }
  }

  func testPicturesLight() { pictures("light") }
  func testPicturesDark() { pictures("dark", dark: true) }
  func testPicturesLargest() { pictures("light-largest", Self.largestText) }
}
