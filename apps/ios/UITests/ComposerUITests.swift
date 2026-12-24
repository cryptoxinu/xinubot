import XCTest

final class ComposerUITests: DemoCase {
  func testWhatIsTypedAfterSendStays() {
    start("talks", trouble: "lost-answers")
    open("post")
    send("first")
    write("second")
    wait(for: "messages", 1)
    seeText("Noted: first")
    XCTAssertEqual(see("composer.text").value as? String, "second")
  }

  func testTheButtonStops() {
    start("talks")
    open("post")
    send("wait")
    see("thread.working")
    tap("composer.stop")
    isGone("thread.working")
    XCTAssertEqual(fact("cancels"), 1)
  }

  func testStopStaysBesideSend() {
    start("talks")
    open("post")
    send("wait")
    see("thread.working")
    write("more")
    let (stop, send) = (see("composer.stop").frame, see("composer.send").frame)
    for frame in [stop, send] {
      XCTAssertGreaterThanOrEqual(min(frame.width, frame.height), 43.9)
    }
    XCTAssertGreaterThanOrEqual(send.minX - stop.maxX, 11.9)
    tap("composer.stop")
    isGone("composer.stop")
    XCTAssertEqual(see("composer.text").value as? String, "more")
  }

  func testAStopWordStops() {
    start("talks")
    open("post")
    send("wait")
    see("thread.working")
    send("Stop")
    isGone("thread.working")
    XCTAssertEqual(fact("cancels"), 0)
  }

  func testAMessageGoesOutWhenTheLineIsBack() {
    start("talks")
    open("post")
    send("cut 3")
    send("still here")
    seeText("Noted: still here")
    stays("messages", 2)
  }

  func testTheLastWordsStayAboveTheKeyboard() {
    start("scene.long", ["XINU_FACTS": "0"])
    open("poppy")
    let last = app.staticTexts["Message 10000."]
    XCTAssertTrue(last.waitForExistence(timeout: Self.patience))
    let gap = see("composer.text").frame.minY - last.frame.maxY
    tap("composer.text")
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: Self.patience))
    XCTAssertEqual(see("composer.text").frame.minY - last.frame.maxY, gap, accuracy: 2)
    XCTAssertLessThan(see("composer.text").frame.maxY, app.keyboards.firstMatch.frame.minY)
    // A pull through the talk takes the keyboard along.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).press(
      forDuration: 0.05,
      thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: Self.patience))
  }

  func testASwipeFromTheEdgeGoesBack() {
    start("talks")
    open("poppy")
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
    edge.press(
      forDuration: 0.05,
      thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
    see("roster.you")
    isGone("composer.text")
  }
}
