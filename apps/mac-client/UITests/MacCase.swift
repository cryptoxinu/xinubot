import XCTest

/// Starts the app on the demo daemon and looks at its window from outside, as assistive technology does. Only a machine
/// without a person before it runs these: they take the screen, the pointer and the keyboard.
@MainActor
class MacCase: XCTestCase {
  let app = XCUIApplication()
  /// Only a test that fails waits this long.
  static let patience: TimeInterval = 30

  private var isReady: XCTNSNotificationExpectation?

  struct Missing: Error, CustomStringConvertible { let description: String }

  /// A test ends by an error of its own. Were it cut off, the system would start the app of the tests anew, in the midst
  /// of all others.
  override func setUp() async throws { continueAfterFailure = true }
  override func tearDown() async throws { app.terminate() }

  /// `layer` is what lies beside the place or over it. `DemoStart` has the names.
  func start(
    _ scene: String, at place: String, _ layer: String = "", _ more: [String: String] = [:]
  ) throws {
    app.launchEnvironment = [
      "XINU_DEMO": scene, "XINU_PLACE": place, "XINU_LAYER": layer, "XINU_DARK": "0",
      // Faces that move all the time would keep the tests waiting for a quiet window.
      "XINU_STILL": "1",
    ].merging(more) { $1 }
    // Nothing of the window that a test before this one left behind.
    app.launchArguments = ["-ApplePersistenceIgnoreState", "YES"]
    isReady = comes("ready")
    app.launch()
    guard app.windows.firstMatch.waitForExistence(timeout: Self.patience) else {
      throw Missing(description: "the app has no window")
    }
  }

  private func comes(_ words: String) -> XCTNSNotificationExpectation {
    XCTNSNotificationExpectation(
      name: Notification.Name("dev.example.xinubot.demo.there"), object: words,
      notificationCenter: DistributedNotificationCenter.default())
  }

  private func wait(for expected: XCTestExpectation, _ what: String) throws {
    guard XCTWaiter.wait(for: [expected], timeout: Self.patience) == .completed else {
      throw Missing(description: what)
    }
  }

  /// To another page of the same app, which is much sooner there than a new one.
  func go(_ order: String) throws {
    if let isReady { try wait(for: isReady, "the app takes no orders") }
    isReady = nil
    let there = comes(order)
    DistributedNotificationCenter.default().postNotificationName(
      Notification.Name("dev.example.xinubot.demo.go"), object: order, userInfo: nil,
      deliverImmediately: true)
    try wait(for: there, "no way to \(order)")
  }

  func element(_ id: String) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: id).firstMatch
  }

  @discardableResult
  func see(_ id: String) throws -> XCUIElement {
    let found = element(id)
    guard found.exists || found.waitForExistence(timeout: Self.patience) else {
      // What was in the window instead, for whoever reads the log.
      print(app.windows.firstMatch.debugDescription)
      throw Missing(description: "no \(id)")
    }
    return found
  }

  func isGone(_ id: String, _ line: UInt = #line) {
    let left = element(id)
    XCTAssertTrue(
      !left.exists || left.waitForNonExistence(timeout: Self.patience), "\(id) is still there",
      line: line)
  }

  func wait(_ what: String, until holds: () throws -> Bool) throws {
    let end = Date(timeIntervalSinceNow: Self.patience)
    while try !holds() {
      guard Date() < end else { throw Missing(description: "not so: \(what)") }
      RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.2))
    }
  }

  func escape() { app.typeKey(.escape, modifierFlags: []) }

  /// Everything in the window, in the order in which it is read.
  func reach() throws -> [Reached] {
    var found: [Reached] = []
    func walk(_ node: any XCUIElementSnapshot) {
      // The bar at the side of a list, and the three buttons of every window, belong to the system.
      guard node.elementType != .scrollBar, !node.identifier.hasPrefix("_XCUI:") else { return }
      found.append(Reached(node))
      for child in node.children { walk(child) }
    }
    walk(try app.windows.firstMatch.snapshot())
    return found
  }
}

/// One thing in the window as assistive technology gets it.
struct Reached: CustomStringConvertible {
  let kind: XCUIElement.ElementType
  let id: String
  let words: String
  let frame: CGRect
  let isLeaf: Bool

  @MainActor init(_ node: any XCUIElementSnapshot) {
    kind = node.elementType
    id = node.identifier
    let said: [String?] = [
      node.label, node.title, node.value as? String, node.placeholderValue,
    ]
    words = said.compactMap(\.self).first { !$0.isEmpty } ?? ""
    frame = node.frame
    isLeaf = node.children.isEmpty
  }

  private static let acting: Set<XCUIElement.ElementType> = [
    .button, .menuButton, .popUpButton, .checkBox, .radioButton, .toggle, .switch, .slider,
    .stepper, .link, .disclosureTriangle, .comboBox,
  ]
  private static let writing: Set<XCUIElement.ElementType> = [
    .textField, .secureTextField, .searchField, .textView,
  ]

  /// What is drawn around a field takes the click for it, and a test of its own clicks there.
  var isWritten: Bool { Self.writing.contains(kind) }
  var acts: Bool { Self.acting.contains(kind) || isWritten }
  /// A pixel may be lost where a size does not fall on whole ones.
  var isSmall: Bool { min(frame.width, frame.height) < 23.5 }

  var description: String {
    "\(kind.rawValue) “\(words.prefix(40))” \(id) \(Int(frame.width))x\(Int(frame.height))"
  }
}
