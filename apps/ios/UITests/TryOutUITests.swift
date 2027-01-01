import XCTest

/// The owner opens a try-out from the page about updates, sees that it is none of their real bots, and comes back (R-569).
final class TryOutUITests: DemoCase {
  private func opens(_ name: String) {
    start("scene.mac.tryout")
    tap("roster.you")
    // At the largest letters it is far down among the cards, and not made before it comes near.
    reach("you.update")
    let step = see("update.tryout.step")
    for _ in 0..<6 where !step.isHittable { app.swipeUp() }
    picture("\(name)-card")
    // After a swipe the page can still glide.
    reach("update.tryout.step")
    see("tryout.band")
    see("roster")
    picture("\(name)-open")
  }

  /// The way out is on the page behind "You". A swipe over the cards may only move them, so the sheet is pulled down at
  /// its band, which does not scroll.
  private func closeYou() {
    let band = see("you").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
      .withOffset(CGVector(dx: 0, dy: -20))
    band.press(forDuration: 0.05, thenDragTo: band.withOffset(CGVector(dx: 0, dy: 600)))
    isGone("you")
  }

  func testItIsMarkedAndTheWayBackLeadsToThePage() {
    opens("tryout")
    tap("roster.you")
    see("you.memory")
    XCTAssertFalse(element("you.update").exists, "it has no part in a try-out")
    XCTAssertTrue(element("tryout.band").exists)
    picture("tryout-you")
    // The page goes on below the place where the export of the real bots would be.
    for _ in 0..<6 where !element("you.mandates").exists { app.swipeUp() }
    see("you.mandates")
    for id in ["you.export", "you.computers", "you.connections", "you.mac"] {
      XCTAssertFalse(element(id).exists, id)
    }
    closeYou()
    comesToRest("tryout.leave")
    tap("tryout.leave")
    isGone("tryout.band")
    see("update.tryout.step")
  }

  func testLargest() {
    app.launchArguments = Self.largestText
    opens("tryout-largest")
  }
}
