import XCTest

final class ComposerUITests: DemoCase {
  func testWhatIsTypedAfterSendStays() {
    start("talks", trouble: "lost-answers")
    open("quill")
    send("first")
    write("second")
    wait(for: "messages", 1)
    seeText("Noted: first")
    XCTAssertEqual(see("composer.text").value as? String, "second")
  }

  func testTheButtonStops() {
    start("talks")
    open("quill")
    send("wait")
    see("thread.working")
    tap("composer.stop")
    isGone("thread.working")
    XCTAssertEqual(fact("cancels"), 1)
  }

  func testStopStaysBesideSend() {
    start("talks")
    open("quill")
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
    open("quill")
    send("wait")
    see("thread.working")
    send("Stop")
    isGone("thread.working")
    XCTAssertEqual(fact("cancels"), 0)
  }

  func testAMessageGoesOutWhenTheLineIsBack() {
    start("talks")
    open("quill")
    send("cut 3")
    send("still here")
    seeText("Noted: still here")
    stays("messages", 2)
  }
}
