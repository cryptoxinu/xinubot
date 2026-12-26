import AppKit
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuFeatures
import XinuPlatform
import XinuProtocol
import XinuSync

@testable import XinuMac

/// The whole window with the invented talks, far away from any screen, so that nothing shows up while tests run.
@MainActor
final class TestWindow {
  let window: NSWindow
  let desk = Desk()
  let demo: Demo
  let session = TestSession()

  init(
    _ scene: String = "mac.work", size: CGSize = CGSize(width: 1280, height: 800),
    mirror: any MirrorVault = MemoryVault(persistent: true),
    prepare: (Demo) async -> Void = { _ in }
  ) async throws {
    WindowPicture.alwaysInFront()
    TextSize.shared.show(1)
    demo = try await Demo(
      .scene(scene), session: session, mirror: mirror, biometry: .touchID, pace: .milliseconds(1))
    await prepare(demo)
    window = FarWindow(
      contentRect: CGRect(origin: CGPoint(x: -20_000, y: -20_000), size: size),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    let content = NSHostingView(
      rootView: AppView(
        client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens
      )
      .background(WindowSetup(hidesButtons: false)))
    // As its own content view it would shrink the window to its smallest size.
    let frame = NSView(frame: CGRect(origin: .zero, size: size))
    content.frame = frame.bounds
    content.autoresizingMask = [.width, .height]
    content.sizingOptions = []
    frame.addSubview(content)
    window.contentView = frame
    window.setContentSize(size)
    window.orderBack(nil)
    try await wait("a talk is open") { desk.isInTalk }
    desk.open("poppy")
    try await settle()
  }

  isolated deinit {
    window.close()
    if isRead { read(false) }
  }

  /// The system would bring a window with a title back to the screen.
  private final class FarWindow: NSWindow {
    override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
  }

  /// Away from a screen nothing asks the views for their next frame, so this does, as often as a screen would.
  func settle(_ time: Duration = .milliseconds(500)) async throws {
    let end = ContinuousClock.now + time
    repeat {
      try await Task.sleep(for: min(time, .milliseconds(16)))
      window.layoutIfNeeded()
    } while ContinuousClock.now < end
  }

  func wait(
    _ what: Comment, at place: SourceLocation = #_sourceLocation, _ holds: () -> Bool
  ) async throws {
    for _ in 0..<600 where !holds() { try await settle(.milliseconds(25)) }
    #expect(holds(), what, sourceLocation: place)
  }

  /// A click at a point that is counted from the top left, as in the design.
  func click(_ x: CGFloat, _ y: CGFloat) {
    let point = CGPoint(x: x, y: window.frame.height - y)
    for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] { send(type, point) }
  }

  private func send(_ type: NSEvent.EventType, _ point: CGPoint) {
    guard
      let event = NSEvent.mouseEvent(
        with: type, location: point, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
    else { return }
    window.sendEvent(event)
  }

  /// The pointer goes down on an element and up again after `time`.
  func press(
    on id: String, for time: Duration = .zero, at place: SourceLocation = #_sourceLocation
  ) async throws {
    try await wait("\(id) is there", at: place) { element(id) != nil }
    let frame = try #require(element(id), sourceLocation: place).accessibilityFrame()
    let point = window.convertPoint(fromScreen: CGPoint(x: frame.midX, y: frame.midY))
    send(.leftMouseDown, point)
    if time > .zero { try await settle(time) }
    send(.leftMouseUp, point)
    try await settle(.milliseconds(50))
  }

  private var isRead = false

  /// SwiftUI names its elements only where assistive technology asks for them.
  private func read(_ on: Bool) {
    isRead = on
    NSApplication.shared.perform(
      NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: on as NSNumber,
      with: "AXEnhancedUserInterface")
  }

  /// What carries this name, as VoiceOver finds it.
  func element(_ id: String) -> (any NSAccessibilityProtocol)? {
    if !isRead { read(true) }
    func find(_ node: Any) -> (any NSAccessibilityProtocol)? {
      guard let node = node as? any NSAccessibilityProtocol else { return nil }
      if node.accessibilityIdentifier() == id { return node }
      for child in node.accessibilityChildren() ?? [] {
        if let found = find(child) { return found }
      }
      return nil
    }
    return window.contentView?.subviews.first.flatMap { find($0) }
  }

  func says(_ id: String) -> String { element(id)?.accessibilityLabel() ?? "" }

  func press(
    _ characters: String, code: UInt16 = 0, _ flags: NSEvent.ModifierFlags = [],
    in sheet: NSWindow? = nil
  ) {
    let window = sheet ?? self.window
    for type in [NSEvent.EventType.keyDown, .keyUp] {
      guard
        let event = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: flags,
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: characters, charactersIgnoringModifiers: characters,
          isARepeat: false, keyCode: code)
      else { continue }
      window.sendEvent(event)
    }
  }

  /// The messages on screen by how they begin, each with its place. Views are used again for other rows; words are not.
  func words() -> [String: CGFloat] {
    var found: [String: CGFloat] = [:]
    func walk(_ node: Any) {
      guard let node = node as? any NSAccessibilityProtocol else { return }
      for case let text? in [node.accessibilityLabel(), node.accessibilityValue() as? String]
      where text.contains(where: \.isNumber) {
        found[String(text.prefix(24))] = node.accessibilityFrame().maxY
      }
      for child in node.accessibilityChildren() ?? [] { walk(child) }
    }
    if let talk { walk(talk) }
    return found
  }

  var talk: NSScrollView? {
    all(NSScrollView.self).filter { !($0.documentView is NSTextView) }
      .max { $0.frame.width < $1.frame.width }
  }

  func all<V: NSView>(_ kind: V.Type) -> [V] {
    func below(_ view: NSView) -> [V] {
      ((view as? V).map { [$0] } ?? []) + view.subviews.flatMap(below)
    }
    return window.contentView.map(below) ?? []
  }

  static let escape = ("\u{1B}", UInt16(53))
}

@MainActor @Suite(.serialized) struct WindowTests {
  /// The header lies where a window has its title. The system must not take the clicks there for a drag.
  @Test func theButtonsOfTheHeaderTakeClicks() async throws {
    let app = try await TestWindow()
    #expect(app.desk.isPlain)
    app.click(1280 - 60, 27)
    try await app.wait("the computer opens") { !app.desk.isPlain }
    app.click(307, 27)
    try await app.settle()
    #expect(app.window.frame.width == 1280, "\(app.window.frame), \(app.desk.wantsSidebar)")
  }

  @Test func theComposerHasTheKeyboardAndLetsGoOfItForADecision() async throws {
    let app = try await TestWindow()
    try await app.wait("the composer has the keyboard") {
      app.window.firstResponder is NSTextView
    }
    app.desk.open("mara")
    try await app.settle()
    app.desk.signFirst()
    try await app.settle()
    #expect(!(app.window.firstResponder is NSTextView))
    // Narrower than the talk and wider than the sidebar: what gets signed, with the foot of the sheet below it.
    let facts = try #require(
      app.all(NSScrollView.self).first { (400..<560).contains($0.frame.width) })
    #expect(facts.convert(facts.bounds, to: nil).minY > 80, "the foot lies over what gets signed")
    app.press("\r", code: 36)
    try await app.settle(.milliseconds(200))
    #expect(app.demo.vault.state.withLock { $0.prompts.isEmpty }, "Return does not sign")
    app.press(TestWindow.escape.0, code: TestWindow.escape.1)
    try await app.wait("the composer has it again") { app.window.firstResponder is NSTextView }
    #expect(app.demo.vault.state.withLock { $0.prompts.isEmpty })
  }

  /// The lock of the Mac closes the app. After it the same talk is there, with the words that were half written and the
  /// keyboard in the field.
  @Test func theWindowComesBackAsItWas() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let app = try await TestWindow(
      mirror: FolderVault(folder: folder, key: Data(repeating: 7, count: 32)))
    app.desk.open("mara")
    try await app.settle()
    app.press("h", code: 4)
    try await app.settle()
    let talk = app.desk.spot
    app.session.send(.locked)
    try await app.wait("the names are gone") { !app.desk.isReady }
    app.session.send(.active)
    try await app.wait("open again") { app.desk.isReady }
    #expect(app.desk.spot == talk)
    try await app.wait("the words and the keyboard") {
      (app.window.firstResponder as? NSTextView)?.string == "h"
    }
  }

  /// A card that was opened whole lies beside the talk and not over it, and is there again after the lock.
  @Test func aCardOpensBesideTheTalk() async throws {
    let app = try await TestWindow("mac.draft")
    app.desk.open("post")
    try await app.settle()
    app.desk.openCard()
    try await app.wait("the card is beside the talk") { app.element("panel.close") != nil }
    #expect(app.window.attachedSheet == nil && app.element("composer.text") != nil)
    app.session.send(.locked)
    try await app.wait("it is gone behind the lock") { app.element("panel.close") == nil }
    app.session.send(.active)
    try await app.wait("it is there again") { app.element("panel.close") != nil }
    app.press(TestWindow.escape.0, code: TestWindow.escape.1)
    try await app.wait("Escape puts it away") { app.desk.isPlain }
  }

  /// Whoever read further up finds the same words there after another bot, and after the lock.
  @Test func aTalkIsFoundWhereItWasRead() async throws {
    let app = try await TestWindow { demo in await Self.fill(demo, 200) }
    try await app.settle()
    let talk = try #require(app.talk)
    for _ in 0..<40 {
      let top = talk.contentView.bounds.minY
      talk.contentView.scroll(to: CGPoint(x: 0, y: max(0, top - 60)))
      talk.reflectScrolledClipView(talk.contentView)
      try await app.settle(.milliseconds(16))
    }
    try await app.settle()
    let read = app.words()
    #expect(read.count > 2)
    func isThere(_ when: Comment) async throws {
      try await app.settle(.milliseconds(900))
      let moves = app.words().compactMap { text, y in read[text].map { abs($0 - y) } }
      #expect(moves.count > 2 && moves.allSatisfy { $0 < 4 }, when)
    }
    app.desk.open("mara")
    try await app.settle()
    app.desk.open("poppy")
    try await isThere("after another bot")
    app.session.send(.locked)
    try await app.wait("locked") { !app.desk.isReady }
    app.session.send(.active)
    try await app.wait("open again") { app.desk.isReady }
    try await isThere("after the lock")
  }

  /// The letters pick only when the card has the keyboard; in the composer they are text.
  @Test func aLetterPicksOnceTheCardHasTheKeyboard() async throws {
    let app = try await TestWindow("mac.choice")
    func answers() async -> Int {
      await app.demo.daemon.seen.count { $0.path.hasSuffix("/answer") }
    }
    app.press("b", code: 11)
    try await app.settle()
    #expect(await answers() == 0)
    let composer = try #require(app.window.firstResponder as? NSTextView)
    #expect(composer.string == "b")
    // Between the edge of the card, where the talk begins, and the keys of its rows.
    app.click(408, 252)
    try await app.settle()
    #expect(await answers() == 0, "a click beside the rows picks nothing")
    #expect(app.window.firstResponder !== composer)
    app.press("b", code: 11)
    for _ in 0..<100 where await answers() == 0 { try await app.settle(.milliseconds(25)) }
    #expect(await answers() == 1)
  }

  /// "Bigger" in the menu "View". What is open grows at once, the letters that the owner writes included, and a talk
  /// goes on showing its end.
  @Test func everythingInTheWindowGrowsTogether() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow { demo in await Self.fill(demo, 60) }
    for size in [1.6, 2, 0.9, 1] as [CGFloat] {
      TextSize.shared.show(size)
      try await app.settle(.milliseconds(700))
      let field = try #require(app.all(NSTextView.self).first { $0.isEditable })
      #expect(field.font?.pointSize == Compat.grown(14))
      let talk = try #require(app.talk)
      let document = try #require(talk.documentView)
      let gap = document.frame.height + talk.contentInsets.bottom - talk.documentVisibleRect.maxY
      #expect(abs(gap) < 2, "at \(size) the end is \(gap) away")
    }
  }

  /// The words that send the reader to the end take no room from the facts, or they would hide an end that fits.
  @Test func whatFitsIsNotAskedToBeScrolled() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow()
    TextSize.shared.show(2)
    app.desk.open("mara")
    try await app.settle()
    let before = app.all(NSScrollView.self)
    app.desk.signFirst()
    try await app.settle(.milliseconds(900))
    let sheet = try #require(app.all(NSScrollView.self).first { !before.contains($0) })
    let facts = try #require(sheet.documentView).frame.height
    #expect(facts > 200 && facts <= sheet.frame.height + 1, "\(facts) in \(sheet.frame.height)")
  }

  /// With very large letters the computer covers the talk, and its steps still stand below its picture.
  @Test func theStepsStandBelowTheScreen() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow()
    for size in [1, 2] as [CGFloat] {
      TextSize.shared.show(size)
      try await app.settle()
      let before = app.all(NSScrollView.self)
      app.desk.togglePanel(Desk.computer)
      try await app.settle(.milliseconds(900))
      let panel = try #require(app.all(NSScrollView.self).first { !before.contains($0) })
      let parts = try #require(panel.documentView).frame
      // The picture is 16 to 10 and as wide as the panel. Two steps are the least that stand below it.
      let steps = parts.height - parts.width / 1.6
      #expect(steps > 2 * Compat.grown(20), "at \(size) \(steps) is left in \(parts)")
      app.desk.closePanel()
      try await app.settle()
    }
  }

  /// While the window changes its width a talk that shows its end goes on showing it.
  @Test func theEndStaysInViewWhileTheWindowChanges() async throws {
    let app = try await TestWindow { demo in await Self.fill(demo, 200) }
    try await app.settle()
    for width in [1240, 1100, 960, 900, 1000, 1280, 1500] as [CGFloat] {
      app.window.setContentSize(CGSize(width: width, height: 700))
      try await app.settle(.milliseconds(250))
      let talk = try #require(app.talk)
      let document = try #require(talk.documentView)
      let gap = document.frame.height + talk.contentInsets.bottom - talk.documentVisibleRect.maxY
      #expect(abs(gap) < 2, "at \(width) the end is \(gap) away")
    }
  }

  /// What was said before comes in above. The words that are being read stay under the eye.
  @Test func olderWordsDoNotMoveWhatIsRead() async throws {
    let app = try await TestWindow { demo in await Self.fill(demo, 600) }
    try await app.settle()
    let talk = try #require(app.talk)
    func scrollUp() async throws {
      let top = talk.contentView.bounds.minY
      talk.contentView.scroll(to: CGPoint(x: 0, y: max(0, top - 60)))
      talk.reflectScrolledClipView(talk.contentView)
      try await app.settle(.milliseconds(16))
    }
    // While sizes still settle, the talk may go back to its end a few times before it lets go.
    for _ in 0..<12 { try await scrollUp() }
    var last = app.words()
    var height = talk.documentView?.frame.height ?? 0
    var pages = 0
    for _ in 0..<260 {
      let top = talk.contentView.bounds.minY
      try await scrollUp()
      let now = app.words()
      let length = talk.documentView?.frame.height ?? 0
      if length > height + 1000 { pages += 1 }
      // Rows that were never seen have a guessed height, so what is read may be off by less than a line.
      let moves = now.compactMap { text, y in last[text].map { $0 - y } }
      #expect(
        !moves.isEmpty && moves.allSatisfy { (-20...80).contains($0) },
        "at \(top) of \(length): \(moves)")
      last = now
      height = length
    }
    #expect(pages >= 2)
  }

  static func fill(_ demo: Demo, _ count: Int) async {
    let threads = await demo.daemon.threads
    guard let thread = threads.first(where: { $0.bot == "poppy" })?.id else { return }
    let start = Date(timeIntervalSinceNow: -Double(count) * 60)
    for index in 0..<count {
      let date = start + Double(index) * 60
      let isOwner = index.isMultiple(of: 3)
      let words =
        isOwner
        ? "And number \(index)?"
        : "**\(index)** is done. It took a moment, and here is what came of it, in a line or two."
      let id = await demo.daemon.id("msg", at: date)
      await demo.daemon.add(
        message: MessageRecord(
          id: id, threadId: thread, role: isOwner ? .owner : .bot,
          source: isOwner ? .owner : .bot,
          blocks: [.text(TextBlock(text: words, inputKind: isOwner ? .typed : nil))],
          origin: isOwner ? .owner : .agent, createdAt: date.millis))
    }
  }
}
