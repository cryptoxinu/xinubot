import XCTest

/// From a table to what was changed in one of its rows, in the running app: Undo, the way to the talk, and the ticks.
final class TrackerUITests: DemoCase {
  private func changes() {
    start("tracker")
    open("poppy")
    tap("kit.act.changes")
    tap("record.rec_01JZ0000000000000000000001")
    see("revision.2")
  }

  func testAChangeIsTakenBack() {
    changes()
    picture("tracker-changes")
    tap("record.undo")
    see("revision.3")
    tap("record_changes.close")
    isGone("record_changes")
  }

  func testASourceLeadsToTheTalk() {
    changes()
    tap("record.source")
    seeText("Alder wants to meet. Send them the deck.")
  }

  func testWhatIsNotTickedIsLeftOut() {
    start("tracker")
    open("poppy")
    tap("tick.rec_1:stage")
    see("proposal.take")
    seeText("Take 2 of 3")
  }
}
