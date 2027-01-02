import XCTest

/// Photos, a scan and files on their way into a message, as the owner's finger does it. The camera, the scanner and the
/// photo picker of the system are played by the demo, for no test reaches them.
final class AttachUITests: DemoCase {
  /// The entries of a menu carry the words of the app and no name of their own.
  private func add(_ entry: String, _ line: UInt = #line) {
    tap("composer.add", line)
    let button = app.buttons[entry].firstMatch
    XCTAssertTrue(comes(button), "no “\(entry)”", line: line)
    button.tap()
  }

  func testEveryWayIsInTheMenu() {
    start("talks")
    open("post")
    add("Camera")
    tap("demo.camera.take")
    see("composer.file.0")
    add("Scan a paper")
    tap("demo.scanner.take")
    see("composer.file.1")
    // Closing the camera adds nothing.
    add("Camera")
    tap("demo.camera.close")
    see("composer.file.1")
    XCTAssertFalse(element("composer.file.2").exists)
    tap("composer.add")
    XCTAssertTrue(comes(app.buttons["Files"].firstMatch))
    XCTAssertTrue(app.buttons["Photos"].firstMatch.exists)
  }

  func testTwelvePhotosGoAsOneMessage() {
    app.launchArguments += ["-confirmedPhotoWarning", "NO"]
    start("talks", ["XINU_PICKS": "12"])
    open("post")
    add("Photos")
    see("composer.file.0")
    see("composer.left_out")
    // Nothing leaves before Send.
    let kept = fact("uploads") ?? 0
    tap("composer.send")
    seeText("cards or passwords")
    tap("composer.photo.cancel")
    see("composer.file.0")
    XCTAssertEqual(fact("uploads"), kept)
    XCTAssertEqual(fact("messages"), 0)
    tap("composer.send")
    tap("composer.photo.send")
    seeText("Noted")
    stays("messages", 1)
    XCTAssertEqual(fact("uploads"), kept + 12)
    XCTAssertFalse(element("composer.file.0").exists)
  }

  func testAPhotoThatDoesNotComeHoldsUpNothing() {
    app.launchArguments += ["-confirmedPhotoWarning", "NO"]
    start("talks", trouble: "stuck-photo", ["XINU_PICKS": "2"])
    open("post")
    add("Photos")
    see("composer.file.0")
    see("composer.late")
    picture("a photo that does not come")
    tap("composer.late")
    see("composer.file.1")
    isGone("composer.late")
    tap("composer.send")
    tap("composer.photo.send")
    seeText("Noted")
    stays("messages", 1)
  }

  func testOneIsRemovedAndOneGoesAsItIs() {
    start("talks", ["XINU_PICKS": "2"])
    open("post")
    add("Photos")
    see("composer.file.1")
    app.buttons["Remove IMG_1001.jpg"].firstMatch.tap()
    isGone("composer.file.1")
    tap("composer.file.0")
    // It says in the same breath that the place goes along.
    let words = NSPredicate(
      format: "label BEGINSWITH %@ AND label CONTAINS %@", "Send original", "place")
    let original = app.buttons.matching(words).firstMatch
    XCTAssertTrue(comes(original))
    original.tap()
    let says = NSPredicate(format: "value CONTAINS %@", "Original")
    let marked = expectation(for: says, evaluatedWith: element("composer.file.0"))
    XCTAssertEqual(XCTWaiter.wait(for: [marked], timeout: Self.patience), .completed)
  }
}
