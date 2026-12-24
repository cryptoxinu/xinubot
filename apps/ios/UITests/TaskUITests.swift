import XCTest

/// What a bot was taught, in the running app: the line under the answer with its Undo, the list, and the note.
final class TaskUITests: DemoCase {
  private func talk() {
    start("tasks")
    open("atlas")
    see("receipt")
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
    seeText("Skip basic economy")
    picture("tasks-note")
    tap("task.bring_back")
    let rule = app.staticTexts.matching(NSPredicate(format: "label == %@", "Skip basic economy"))
      .firstMatch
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
