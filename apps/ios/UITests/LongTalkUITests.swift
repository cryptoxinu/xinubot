import XCTest

/// A talk of 10,000 messages. What the owner reads stays where it is while older messages come in above it.
final class LongTalkUITests: DemoCase {
  /// The numbers of the messages on screen. One look at the whole tree is much quicker than one for each element.
  private func shown() throws -> [Int] {
    let screen = app.frame
    var numbers: [Int] = []
    func walk(_ part: any XCUIElementSnapshot) {
      if part.label.hasPrefix("Message "), screen.contains(part.frame),
        let number = Int(part.label.dropFirst(8).prefix { $0.isNumber })
      {
        numbers.append(number)
      }
      part.children.forEach(walk)
    }
    walk(try app.snapshot())
    return numbers
  }

  func testOlderMessagesComeInAboveWithoutAJump() throws {
    // Counting what the daemon has beside what is shown takes too long here.
    start("scene.long", ["XINU_FACTS": "0"])
    open("poppy")
    seeText("Message 10000.")
    var last = try XCTUnwrap(shown().min())
    XCTAssertGreaterThan(last, 9_950)
    for _ in 1...30 {
      app.swipeDown(velocity: 900)
      let now = try shown()
      let first = try XCTUnwrap(now.min())
      XCTAssertLessThanOrEqual(first, last)
      // One pull moves by less than two screens. A page of older messages has 60.
      XCTAssertGreaterThan(first, last - 40, "jumped from \(last) to \(now)")
      last = first
    }
    XCTAssertLessThan(last, 9_880, "older messages did not come in")
    tap("thread.to_end")
    seeText("Message 10000.")
  }
}
