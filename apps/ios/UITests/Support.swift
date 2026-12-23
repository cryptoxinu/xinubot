import XCTest

/// Starts the app on the demo daemon. Each test has its own, so nothing is shared and nothing leaves the simulator.
@MainActor
class DemoCase: XCTestCase {
  let app = XCUIApplication()
  static let patience: TimeInterval = 20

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

  @discardableResult
  func see(_ id: String, _ line: UInt = #line) -> XCUIElement {
    let found = element(id)
    XCTAssertTrue(found.waitForExistence(timeout: Self.patience), "no \(id)", line: line)
    return found
  }

  func tap(_ id: String, _ line: UInt = #line) { see(id, line).tap() }

  func seeText(_ words: String, _ line: UInt = #line) {
    let found = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words))
      .firstMatch
    XCTAssertTrue(found.waitForExistence(timeout: Self.patience), "no “\(words)”", line: line)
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

  func picture(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
