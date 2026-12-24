import XCTest

/// Starts the app on the demo daemon. Each test has its own, so nothing is shared and nothing leaves the simulator.
@MainActor
class DemoCase: XCTestCase {
  let app = XCUIApplication()
  /// A hosted Mac can need half a minute for one look at the screen. Only a test that fails waits this long.
  static let patience: TimeInterval = 60

  override func setUp() async throws { continueAfterFailure = false }

  func start(
    _ scenario: String, trouble: String = "", pace: Int = 5, _ more: [String: String] = [:]
  ) {
    app.launchEnvironment = [
      "XINU_DEMO": scenario, "XINU_TROUBLE": trouble, "XINU_FACTS": "1", "XINU_PACE": "\(pace)",
    ].merging(more) { $1 }
    app.launch()
  }

  func element(_ id: String) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: id).firstMatch
  }

  /// The system looks for the first time after a second, also when the element is there already.
  func comes(_ element: XCUIElement) -> Bool {
    element.exists || element.waitForExistence(timeout: Self.patience)
  }

  /// What comes in with a movement is looked at when it stands still.
  func comesToRest(_ id: String, _ line: UInt = #line) {
    let part = see(id, line)
    let end = Date(timeIntervalSinceNow: Self.patience)
    var last = CGRect.null
    while Date() < end {
      let now = part.frame
      if now == last { return }
      last = now
      RunLoop.current.run(until: Date(timeIntervalSinceNow: 1))
    }
    XCTFail("\(id) still moves", line: line)
  }

  @discardableResult
  func see(_ id: String, _ line: UInt = #line) -> XCUIElement {
    let found = element(id)
    XCTAssertTrue(comes(found), "no \(id)", line: line)
    return found
  }

  func tap(_ id: String, _ line: UInt = #line) { see(id, line).tap() }

  func seeText(_ words: String, _ line: UInt = #line) {
    let found = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words))
      .firstMatch
    XCTAssertTrue(comes(found), "no “\(words)”", line: line)
  }

  func open(_ bot: String) {
    tap("bot.\(bot)")
    see("composer.text")
  }

  func write(_ text: String) {
    let entry = see("composer.text")
    entry.tap()
    entry.typeText(text)
  }

  func send(_ text: String) {
    write(text)
    tap("composer.send")
  }

  func fact(_ name: String) -> Int? {
    let words = element("demo.facts").label.split(separator: " ")
    return words.first { $0.hasPrefix("\(name)=") }.flatMap { Int($0.dropFirst(name.count + 1)) }
  }

  func wait(
    for name: String, _ value: Int, _ line: UInt = #line, _ holds: (Int, Int) -> Bool = (==)
  ) {
    let end = Date(timeIntervalSinceNow: Self.patience)
    while Date() < end {
      if let now = fact(name), holds(now, value) { return }
      RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
    XCTFail("\(name) is \(fact(name) ?? -1), not \(value)", line: line)
  }

  /// Waits until the fact holds, then makes sure that nothing more comes.
  func stays(_ name: String, _ value: Int, _ line: UInt = #line) {
    wait(for: name, value, line)
    let end = Date(timeIntervalSinceNow: 1)
    while Date() < end { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1)) }
    XCTAssertEqual(fact(name), value, name, line: line)
  }

  func isGone(_ id: String, _ line: UInt = #line) {
    let left = element(id)
    XCTAssertTrue(
      !left.exists || left.waitForNonExistence(timeout: Self.patience), "\(id) is still there",
      line: line)
  }

  /// Opens the signing sheet of the card in front.
  func review() {
    tap("action.review")
    see("signing.sheet")
  }

  /// Approve works only after the end of the content was in view.
  func approve(_ line: UInt = #line) {
    let button = see("signing.approve", line)
    if !button.isEnabled { tap("signing.scroll", line) }
    XCTAssertTrue(
      button.isEnabled || button.wait(for: \.isEnabled, toEqual: true, timeout: Self.patience),
      line: line)
    button.tap()
    isGone("signing.sheet", line)
  }

  func picture(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
