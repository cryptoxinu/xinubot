import XCTest

/// 200 streams end while the owner writes and the bot answers. Some take an answer with them, and at times the Mac is
/// too busy for the next connection (E7).
final class ReconnectUITests: DemoCase {
  private static let cuts = 200
  private static let messages = 8

  private func loseNothing(seed: Int) {
    // Once everything is written nothing new gets through, and the waits between two tries grow to their longest.
    start("talks", pace: 4, ["XINU_HURRY": "100"])
    open("quill")
    send("cut \(Self.cuts) seed \(seed)")
    for number in 1...Self.messages { send("message \(number)") }
    let done = NSPredicate { [self] _, _ in (fact("cuts") ?? 0) >= Self.cuts }
    wait(for: [expectation(for: done, evaluatedWith: nil)], timeout: 180)
    stays("messages", Self.messages + 1)
    stays("missing", 0)
    XCTAssertEqual(fact("different"), Self.messages + 1)
    XCTAssertEqual(fact("doubled"), 0)
    XCTAssertEqual(fact("repeated"), 0)
    seeText("Noted: message \(Self.messages)")
  }

  func testFirstSeed() { loseNothing(seed: 1) }
  func testSecondSeed() { loseNothing(seed: 2) }
  func testThirdSeed() { loseNothing(seed: 3) }
}
