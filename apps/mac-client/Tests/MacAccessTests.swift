import AppKit
import Testing
import XinuCompat
import XinuDemo
import XinuFeatures

@testable import XinuMac

/// Rule 31 of L35, in the whole window: what VoiceOver finds on each page, in which order, and how large it is. They stand
/// in the suite of the other windows, because only one window at a time may have the size of the letters.
extension WindowTests {
  /// The pages that one scene has, as `Desk.show` names them, each with what lies beside the talk or over it.
  struct Pages: Sendable, CustomTestStringConvertible {
    let scene: String
    let pages: [String]
    var testDescription: String { scene }

    static let all = [
      Pages(
        scene: "mac.work",
        pages: [
          "bot.poppy", "bot.poppy+computer", "bot.poppy+computer.full", "bot.poppy+search",
          "bot.mara+sign", "bot.ledger+sign", "inbox", "vault", "page.poppy", "access.poppy",
          "memory", "new_bot",
        ]),
      Pages(
        scene: "mac.work",
        pages: [
          "you", "mac", "device", "connection", "relay", "models", "limits", "access", "waiting",
          "folder", "setup",
        ]),
      Pages(scene: "mac.trip", pages: ["bot.atlas", "bot.atlas+comparison", "can-do.atlas"]),
      Pages(scene: "mac.draft", pages: ["bot.post", "bot.post+card"]),
      Pages(scene: "mac.choice", pages: ["bot.poppy"]),
      Pages(scene: "mac.update", pages: ["update", "update+sign"]),
      Pages(scene: "house", pages: ["rooms", "rooms+held.Big lamp", "bot.poppy"]),
      Pages(scene: "connections", pages: ["connections"]),
    ]
  }

  /// Each thing that does something has a name, and is at least 24 by 24 points large, at the usual and at the largest
  /// letters. A link inside a sentence is as high as its line.
  @Test(arguments: Pages.all) func everythingHasANameAndRoomForThePointer(_ asked: Pages)
    async throws
  {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow(asked.scene)
    var faults: Set<String> = []
    for size in [1, 2] as [CGFloat] {
      TextSize.shared.show(size)
      for page in asked.pages {
        try await app.go(to: page)
        let parts = app.reach()
        let acts = parts.filter(\.acts)
        #expect(!acts.isEmpty, "\(page) at \(size): nothing was found on it")
        for part in acts where part.words.isEmpty {
          faults.insert("\(page): no name: \(part)")
        }
        for part in acts where part.role != .link && part.isSmall {
          faults.insert("\(page) at \(size): too small: \(part)")
        }
        for part in parts where part.role == .image && part.words.isEmpty {
          faults.insert("\(page): a picture without words: \(part)")
        }
        await app.leave()
      }
    }
    #expect(faults.isEmpty, "\(faults.count)\n\(faults.sorted().joined(separator: "\n"))")
  }

  /// Sidebar, talk, panel: also where the sidebar floats over the rest.
  @Test func theWindowIsReadFromTheSidebarToThePanel() async throws {
    let app = try await TestWindow()
    func order(_ ids: [String]) async throws {
      let found = app.reach().map(\.id)
      let places = ids.map { found.firstIndex(of: $0) ?? -1 }
      #expect(!places.contains(-1) && places == places.sorted(), "\(ids) at \(places)")
    }
    app.desk.togglePanel(Desk.computer)
    try await app.settle()
    try await order(["roster.search", "header.sidebar", "composer.text", "panel.close"])
    app.desk.closePanel()
    app.window.setContentSize(CGSize(width: 900, height: 600))
    TextSize.shared.show(2)
    defer { TextSize.shared.show(1) }
    try await app.settle()
    if app.element("roster.search") == nil { app.desk.toggleSidebar() }
    try await app.wait("the sidebar floats") { app.element("roster.search") != nil }
    try await order(["roster.search", "header.sidebar", "composer.text"])
  }

  /// Behind a decision to sign nothing is read, and no key arrives there.
  @Test func nothingBehindADecisionIsInReach() async throws {
    let app = try await TestWindow()
    app.desk.open("mara")
    try await app.settle()
    app.desk.search()
    try await app.wait("the search has the keyboard") { app.window.firstResponder is NSTextView }
    app.desk.signFirst()
    try await app.wait("the sheet is there") { app.element("signing.approve") != nil }
    try await app.settle()
    #expect(!(app.window.firstResponder is NSTextView), "the search still takes what is typed")
    for id in ["roster.search", "roster.settings", "header.sidebar", "composer.text"] {
      #expect(app.element(id) == nil, "\(id) is still read")
    }
  }

  /// A panel that needs the room of the talk takes its keyboard too, and gives it back.
  @Test func nothingBehindAPanelIsInReach() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow()
    app.window.setContentSize(CGSize(width: 900, height: 600))
    TextSize.shared.show(2)
    try await app.wait("the composer has the keyboard") {
      app.window.firstResponder is NSTextView
    }
    app.desk.togglePanel(Desk.computer)
    try await app.wait("the talk is out of reach") { app.element("composer.text") == nil }
    #expect(!(app.window.firstResponder is NSTextView))
    app.press("x", code: 7)
    try await app.settle()
    app.desk.closePanel()
    try await app.wait("the composer has it again") { app.window.firstResponder is NSTextView }
    #expect((app.window.firstResponder as? NSTextView)?.string == "")
  }
}

/// One thing in the window as assistive technology gets it.
struct Reached: CustomStringConvertible {
  let role: NSAccessibility.Role?
  let id: String
  let words: String
  let frame: CGRect

  @MainActor init(_ node: any NSAccessibilityProtocol) {
    role = node.accessibilityRole()
    id = node.accessibilityIdentifier() ?? ""
    let said: [String?] = [
      node.accessibilityLabel(), node.accessibilityTitle(), node.accessibilityValue() as? String,
      node.accessibilityPlaceholderValue(),
    ]
    words = said.compactMap(\.self).first { !$0.isEmpty } ?? ""
    frame = node.accessibilityFrame()
  }

  private static let acting: Set<NSAccessibility.Role> = [
    .button, .menuButton, .popUpButton, .checkBox, .radioButton, .textField, .textArea, .link,
    .slider, .disclosureTriangle, .comboBox,
  ]

  var acts: Bool { role.map(Self.acting.contains) ?? false }
  /// A pixel may be lost where a size does not fall on whole ones.
  var isSmall: Bool { min(frame.width, frame.height) < 23.5 }

  var description: String {
    "\(role?.rawValue ?? "nothing") “\(words.prefix(40))” \(id) \(Int(frame.width))x\(Int(frame.height))"
  }
}

extension TestWindow {
  /// "bot.mara+sign": a page, and what lies beside it or over it.
  func go(to page: String) async throws {
    let parts = page.split(separator: "+", maxSplits: 1).map(String.init)
    desk.show(parts[0])
    try await settle(.milliseconds(600))
    if parts.count > 1 {
      desk.show(layer: parts[1])
      try await settle(.milliseconds(600))
    }
  }

  /// Back to a window with nothing beside its page or over it.
  func leave() async {
    for _ in 0..<4 {
      press(Self.escape.0, code: Self.escape.1)
      try? await settle(.milliseconds(150))
    }
  }

  /// Everything in the window in the order in which VoiceOver walks through it.
  func reach() -> [Reached] {
    if !isRead { read(true) }
    var found: [Reached] = []
    func walk(_ node: Any) {
      guard let node = node as? any NSAccessibilityProtocol else { return }
      if node.isAccessibilityElement() { found.append(Reached(node)) }
      for child in node.accessibilityChildren() ?? [] { walk(child) }
    }
    if let content = window.contentView?.subviews.first { walk(content) }
    return found
  }
}
