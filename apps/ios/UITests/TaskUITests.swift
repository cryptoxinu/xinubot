import XCTest

/// What a bot was taught, in the running app: the line under the answer with its Undo, the list, and the note.
final class TaskUITests: DemoCase {
  private func talk() {
    start("tasks")
    open("atlas")
    see("line.undo")
  }

  private func list() {
    talk()
    tap("thread.menu")
    tap("thread.can_do")
    see("can_do.list")
  }

  private func note() {
    list()
    tap("task.trip-search")
    see("task.origin")
  }

  func testUndoUnderTheAnswer() {
    talk()
    seeText("Trip search changed")
    let all = app.buttons.matching(identifier: "line.undo")
    all.element(boundBy: all.count - 1).tap()
    see("line.undone")
  }

  /// Each tap is sent as the daemon takes it: a wrong one is refused, and then the line does not say that it is done.
  func testAPasswordThatWasReplacedComesBackWithUndo() {
    start("receipts")
    open("atlas")
    seeText("Your password for point.me was replaced.")
    XCTAssertFalse(element("line.undone").exists)
    app.buttons.matching(identifier: "line.undo").element(boundBy: 0).tap()
    see("line.undone")
    // Only this one is done: the rule further down can still be taken back.
    XCTAssertEqual(app.buttons.matching(identifier: "line.undo").count, 1)
  }

  func testAnotherPasswordIsTakenAndARuleIsAppliedToAllWithATap() {
    start("receipts")
    open("atlas")
    tap("line.use")
    see("line.used")
    seeText("Mara keeps its own rule.")
    tap("line.apply")
    see("line.applied")
    picture("tasks-receipts")
  }

  func testListShowsWhatWasTaughtAndWhatWasPickedUp() {
    list()
    see("task.trip-search")
    see("task.trip-receipts")
    picture("tasks-list")
    tap("can_do.done")
    isGone("can_do.list")
  }

  func testNoteBringsBackAnEarlierVersion() {
    note()
    // A line is read with its number and its day. What an earlier version changed is said below, and stays.
    let rule = app.descendants(matching: .any).matching(
      NSPredicate(
        format: "label CONTAINS %@ AND NOT label CONTAINS %@", "Skip basic economy",
        "Skip basic economy added")
    ).firstMatch
    XCTAssertTrue(comes(rule), "the rule stands in the note")
    picture("tasks-note")
    tap("task.bring_back")
    XCTAssertTrue(!rule.exists || rule.waitForNonExistence(timeout: Self.patience))
  }

  func testChangingATaskIsSaidInTheTalk() {
    note()
    tap("task.tell")
    see("composer.about")
    seeText("Change Trip search")
    see("composer.text")
  }
}
