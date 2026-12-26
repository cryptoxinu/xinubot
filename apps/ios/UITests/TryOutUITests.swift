import XCTest

/// The owner opens a try-out from the page about updates, sees that it is none of their real bots, and comes back (R-569).
final class TryOutUITests: DemoCase {
  private func opens(_ name: String) {
    start("scene.mac.tryout")
    tap("roster.you")
    let update = see("you.update")
    if !update.isHittable { app.swipeUp() }
    update.tap()
    let step = see("update.tryout.step")
    for _ in 0..<6 where !step.isHittable { app.swipeUp() }
    picture("\(name)-card")
    step.tap()
    see("tryout.band")
    see("roster")
    picture("\(name)-open")
  }

  func testItIsMarkedAndTheWayBackLeadsToThePage() {
    opens("tryout")
    tap("roster.you")
    see("you.memory")
    XCTAssertFalse(element("you.update").exists, "it has no part in a try-out")
    XCTAssertTrue(element("tryout.band").exists)
    picture("tryout-you")
    tap("tryout.leave")
    isGone("tryout.band")
    see("update.tryout.step")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    opens("tryout-largest")
  }
}
