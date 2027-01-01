import XCTest

/// Starts the app on the demo daemon. Each test has its own, so nothing is shared and nothing leaves the simulator.
@MainActor
class DemoCase: XCTestCase {
  let app = XCUIApplication()
  /// A hosted Mac can need half a minute for one look at the screen. Only a test that fails waits this long.
  static let patience: TimeInterval = 60
  static let largeText = [
    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM",
  ]
  static let largestText = [
    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
  ]

  override func setUp() async throws { continueAfterFailure = false }

  func start(
    _ scenario: String, trouble: String = "", pace: Int = 5, _ more: [String: String] = [:]
  ) {
    app.launchEnvironment = [
      "XINU_DEMO": scenario, "XINU_TROUBLE": trouble, "XINU_FACTS": "1", "XINU_PACE": "\(pace)",
      // Faces that move all the time would keep the tests waiting for a quiet screen.
      "XINU_STILL": "1",
      // The demo decides this itself. `TEST_RUNNER_XINU_DARK=1 xcodebuild …` makes every picture a dark one.
      "XINU_DARK": ProcessInfo.processInfo.environment["XINU_DARK"] ?? "0",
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
    let isThere = comes(found)
    // What was on the screen instead, for whoever reads the log.
    if !isThere { print(app.debugDescription) }
    XCTAssertTrue(isThere, "no \(id)", line: line)
    return found
  }

  func tap(_ id: String, _ line: UInt = #line) { see(id, line).tap() }

  /// Brings it to where a finger reaches it, waits until the page lies still, and taps. A page that still glides takes a
  /// touch for its own.
  func reach(_ id: String, _ line: UInt = #line) {
    for _ in 0..<12 {
      let part = element(id)
      if part.exists, part.isHittable { break }
      app.swipeUp()
    }
    comesToRest(id, line)
    tap(id, line)
  }

  /// By its words: what stands in a section of a menu comes without its identifier.
  func tapInMenu(_ words: String, _ line: UInt = #line) {
    let item = app.buttons[words].firstMatch
    XCTAssertTrue(comes(item), "no “\(words)”", line: line)
    item.tap()
  }

  /// Further down on a long page, where nothing is made before it comes near. “You” is a sheet without a way back, so
  /// there it is `reach`.
  func goDown(to id: String, _ line: UInt = #line) {
    // The page itself is there first, or the first look would be at an empty one.
    see("header.back", line)
    for _ in 0..<8 where !element(id).exists || !element(id).isHittable { app.swipeUp() }
    see(id, line)
  }

  /// The page of the camera slides in, and a touch on the way goes beside the button.
  func reads(_ code: String, _ line: UInt = #line) {
    comesToRest(code, line)
    tap(code, line)
  }

  func seeText(_ words: String, _ line: UInt = #line) {
    let found = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words))
      .firstMatch
    XCTAssertTrue(comes(found), "no “\(words)”", line: line)
  }

  /// The banner says in a few words what is wrong, and its sheet says what helps.
  func banner(_ words: String, _ line: UInt = #line) {
    let banner = see("link.banner", line)
    let says = NSPredicate(format: "label CONTAINS %@", words)
    let found = expectation(for: says, evaluatedWith: banner)
    XCTAssertEqual(
      XCTWaiter.wait(for: [found], timeout: Self.patience), .completed,
      "the banner says “\(banner.label)”", line: line)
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
    let all = element("demo.facts").label
    XCTFail("\(name) is \(fact(name) ?? -1), not \(value): \(all)", line: line)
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
    let isGone = !left.exists || left.waitForNonExistence(timeout: Self.patience)
    // What lies over it, or what the app says of it, for whoever reads the log.
    if !isGone { print(app.debugDescription) }
    XCTAssertTrue(isGone, "\(id) is still there", line: line)
  }

  /// Opens the signing sheet of the card in front.
  func review() {
    // The talk opens with a movement and goes to its end by itself.
    comesToRest("action.review")
    tap("action.review")
    see("signing.sheet")
  }

  /// A short sheet finds out by itself, a moment after it came, that its end is in view. With the largest letters the
  /// buttons come after the words, so there one scrolls to them. Says whether it took a tap.
  @discardableResult
  func readsToTheEnd(_ button: XCUIElement, _ line: UInt = #line) -> Bool {
    let isReady = { (time: TimeInterval) in
      button.isEnabled || button.wait(for: \.isEnabled, toEqual: true, timeout: time)
    }
    if isReady(3) { return false }
    let way = element("signing.scroll")
    let isAsked = way.exists
    if isAsked { way.tap() }
    for _ in 0..<12 where !isAsked && !isReady(0.3) { app.swipeUp() }
    XCTAssertTrue(isReady(Self.patience), "\(button) stays grey", line: line)
    return isAsked
  }

  /// Approve works only after the end of the content was in view.
  func approve(_ line: UInt = #line) {
    let button = see("signing.approve", line)
    readsToTheEnd(button, line)
    button.tap()
    isGone("signing.sheet", line)
  }

  /// The sheet has no button for this on the phone: a pull at its top puts it away, and nothing is signed.
  func pullDown(_ sheet: String, _ line: UInt = #line) {
    let top = see(sheet, line).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02))
    top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: 600)))
    isGone(sheet, line)
  }

  /// "Always" and "For the rest of this task" wait until the act itself was read.
  func choose(_ choice: String, _ line: UInt = #line) {
    let way = see("signing.choice.\(choice)", line)
    readsToTheEnd(way, line)
    way.tap()
    see("signing.back", line)
  }

  func picture(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
