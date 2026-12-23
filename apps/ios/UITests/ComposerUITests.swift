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
