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

  /// Where each message on screen begins, once nothing moves any more.
  private func places() throws -> [Int: CGFloat] {
    var last: [Int: CGFloat] = [:]
    for _ in 0..<20 {
      var now: [Int: CGFloat] = [:]
      func walk(_ part: any XCUIElementSnapshot) {
        if part.label.hasPrefix("Message "), part.frame.intersects(app.frame),
          let number = Int(part.label.dropFirst(8).prefix { $0.isNumber }), now[number] == nil
        {
          now[number] = part.frame.minY
        }
        part.children.forEach(walk)
      }
      walk(try app.snapshot())
      if !now.isEmpty, now == last { return now }
      last = now
    }
    XCTFail("the talk does not come to rest")
    return last
  }

  /// A pull so slow that the talk stands still when the finger lifts. The first ten points tell a pull from a touch.
  private func pull(by finger: CGFloat) {
    let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
    from.press(
      forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: finger + 10)),
      withVelocity: XCUIGestureVelocity(100), thenHoldForDuration: 0.4)
  }

  /// Swipes to where the next page is soon asked for. The talk has 600 messages, and a page 60 of them.
  private func goUp(to number: Int) throws {
    for _ in 0..<40 {
      guard let first = try places().keys.min(), first > number else { return }
      app.swipeDown(velocity: 900)
    }
  }

  /// The height of a row that was never drawn is a guess, and a bad one where the messages differ this much.
  func testOlderMessagesOfAnyLengthDoNotMoveWhatIsRead() throws {
    start("scene.uneven", ["XINU_FACTS": "0"])
    open("poppy")
    seeText("Message 600.")
    let finger: CGFloat = 250
    for page in [541, 481] {
      try goUp(to: page + 18)
      var before = try places()
      for _ in 0..<12 {
        pull(by: finger)
        let now = try places()
        let moves = now.compactMap { number, y in before[number].map { y - $0 } }
        XCTAssertFalse(moves.isEmpty, "no message is in both looks")
        // The words go as far as the finger, whether a page came in or not.
        XCTAssertTrue(
          moves.allSatisfy { abs($0 - finger) < 2 },
          "\(before.keys.min() ?? 0) to \(now.keys.min() ?? 0): \(moves)")
        before = now
        if (now.keys.min() ?? 0) < page { break }
      }
      XCTAssertLessThan(before.keys.min() ?? .max, page, "older messages did not come in")
    }
  }

  /// A tap at the top of the screen, after older messages came in.
  func testATapAtTheTopGoesToTheOldestMessage() throws {
    start("scene.uneven", ["XINU_FACTS": "0"])
    open("poppy")
    seeText("Message 600.")
    try goUp(to: 536)
    let read = try XCTUnwrap(places().keys.min())
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 70, dy: 28)).tap()
    let now = try XCTUnwrap(places().keys.min())
    XCTAssertLessThanOrEqual(now, 483, "from \(read)")
  }
}
