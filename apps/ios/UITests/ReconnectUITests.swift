import XCTest

/// 200 streams end while the owner writes and the bot answers. Some take an answer with them, and at times the Mac is
/// too busy for the next connection (E7).
final class ReconnectUITests: DemoCase {
  private static let cuts = 200
  private static let messages = 8

  private func loseNothing(seed: Int) {
    // Once everything is written nothing new gets through, and the waits between two tries grow to their longest.
    start("talks", pace: 4, ["XINU_HURRY": "100"])
    open("post")
    send("cut \(Self.cuts) seed \(seed)")
    for number in 1...Self.messages { send("message \(number)") }
    let done = NSPredicate { [self] _, _ in (fact("cuts") ?? 0) >= Self.cuts }
    wait(for: [expectation(for: done, evaluatedWith: nil)], timeout: 180)
    // First that no word is lost, then that each was a message of its own, and that the phone shows them in the order in
    // which they were written.
    stays("numbered", Self.messages)
    stays("messages", Self.messages + 1)
    stays("waiting", 0)
    stays("missing", 0)
    stays("ordered", Self.messages)
    XCTAssertEqual(fact("different"), Self.messages + 1)
    XCTAssertEqual(fact("doubled"), 0)
    XCTAssertEqual(fact("repeated"), 0)
    seeText("Noted: message \(Self.messages)")
  }

  /// The screen moves with every cut, and a tap that comes in between counts too. It goes to a place on the screen and
  /// not to a button that was looked for first, for that look would wait until the screen is quiet.
  func testEveryTapOnSendCounts() {
    let taps = 20
    start("talks", pace: 4, ["XINU_HURRY": "100"])
    open("post")
    send("cut \(Self.cuts) seed 1")
    write("tap 1")
    let middle = see("composer.send").frame
    let place = app.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: middle.midX, dy: middle.midY))
    for number in 1...taps {
      place.tap()
      if number < taps { app.typeText("tap \(number + 1)") }
    }
    stays("messages", taps + 1)
    XCTAssertEqual(fact("different"), taps + 1)
  }

  func testFirstSeed() { loseNothing(seed: 1) }
  func testSecondSeed() { loseNothing(seed: 2) }
  func testThirdSeed() { loseNothing(seed: 3) }
}
