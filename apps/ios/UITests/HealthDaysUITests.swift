import XCTest

/// The page "From your phone" with a finger, on made-up days: switched on with one signature, read, and off again. Each
/// step keeps a picture.
final class HealthDaysUITests: DemoCase {
  private var look = "light"

  private func shot(_ name: String) { picture("\(look)-from-phone-\(name)") }

  /// With the largest letters a page is longer than the screen.
  private func bringUp(_ id: String, _ line: UInt = #line) {
    see("health_days", line)
    for _ in 0..<12 where !(element(id).exists && element(id).isHittable) { app.swipeUp() }
    see(id, line)
  }

  private func switchesOnAndOff() {
    if look == "largest" { app.launchArguments = Self.largestText }
    start(
      "talks",
      ["XINU_FACTS": "0", "XINU_OPEN": "from_phone", "XINU_DARK": look == "dark" ? "1" : "0"])
    comesToRest("health_days.steps")
    shot("off")
    bringUp("health_days.on")
    shot("off-end")
    tap("health_days.on")
    see("signing.sheet")
    shot("signing")
    approve()
    see("health_days.numbers")
    seeText("Steps: ")
    comesToRest("health_days.numbers")
    shot("on")
    bringUp("health_days.delete")
    shot("on-end")
    bringUp("health_days.off")
    tap("health_days.off")
    isGone("health_days.off")
    // The numbers are still there, and nothing was deleted by that.
    bringUp("health_days.delete")
    comesToRest("health_days.delete")
    shot("off-again")
  }

  func testSwitchesOnAndOffLight() { switchesOnAndOff() }
  func testSwitchesOnAndOffDark() {
    look = "dark"
    switchesOnAndOff()
  }
  func testSwitchesOnAndOffLargest() {
    look = "largest"
    switchesOnAndOff()
  }
}
