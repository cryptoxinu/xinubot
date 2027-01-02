import XCTest

/// Work of some hours in the running app: one row that unfolds, Stop on it, the card it waits with, and the wishes.
final class LongWorkUITests: DemoCase {
  func testTheRowUnfoldsAndStops() {
    start("scene.work")
    open("poppy")
    see("work.row")
    tap("work.head")
    seeText("2020 comes next.")
    picture("work-open")
    tap("work.stop")
    seeText("Stopped")
    XCTAssertFalse(element("work.stop").exists)
  }

  func testMoreMoneyIsSigned() {
    start("scene.work_waits")
    open("poppy")
    see("action.stop_here")
    // The card alone ends the job while it waits.
    XCTAssertFalse(element("composer.stop").exists)
    XCTAssertFalse(element("work.stop").exists)
    picture("work-waits")
    tap("action.raise")
    see("signing.sheet")
  }

  func testWishesAreListedAndShared() {
    start("scene.work", ["XINU_OPEN": "wishes"])
    see("wish.calendar.move")
    seeText("6 times")
    see("wishes.share")
    picture("wishes")
  }
}
