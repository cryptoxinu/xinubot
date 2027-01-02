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

  private var isRead = false

  /// SwiftUI names its elements only where assistive technology asks for them.
  func read(_ on: Bool) {
    isRead = on
    NSApplication.shared.perform(
      NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: on as NSNumber,
      with: "AXEnhancedUserInterface")
  }

  /// Whether what is typed goes into a field. Which one, and what of SwiftUI has the keyboard, is tested from outside, in
  /// `UITests`: a Mac without a person before it shows none of its parts in here.
  var hasKeyboard: Bool { window.firstResponder is NSTextView }

  func press(_ characters: String, code: UInt16 = 0, _ flags: NSEvent.ModifierFlags = []) {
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
    if !isRead { read(true) }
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

  /// The elements of SwiftUI answer as the protocol says, and do not say that they are of it. A plain cast finds only the
  /// views of AppKit, such as words that can be selected, and none of the buttons.
  private static func element(_ one: Any) -> (any NSAccessibilityProtocol)? {
    let one = one as AnyObject
    let asks = ["accessibilityIdentifier", "accessibilityFrame", "accessibilityChildren"]
    guard asks.allSatisfy({ one.responds(to: NSSelectorFromString($0)) }) else { return nil }
    return unsafeBitCast(one, to: (any NSAccessibilityProtocol).self)
  }

  /// Every part of the window that has an identifier, in the order in which it is read.
  private var named: [(id: String, place: CGRect)] {
    if !isRead { read(true) }
    var found: [(id: String, place: CGRect)] = []
    func walk(_ all: [Any]) {
      for one in all.compactMap(Self.element) {
        if let id = one.accessibilityIdentifier(), !id.isEmpty {
          found.append((id, one.accessibilityFrame()))
        }
        walk(one.accessibilityChildren() ?? [])
      }
    }
    // The view of SwiftUI lies in a plain one, which says nothing of its own.
    walk(window.contentView?.subviews.first?.accessibilityChildren() ?? [])
    return found
  }

  /// For the message of a test that misses one.
  var names: [String] { named.map(\.id) }

  /// Where a part of the window stands on the screen, by its identifier.
  func place(of id: String) -> CGRect? { named.first { $0.id == id }?.place }

  /// What scrolls in the window, without the field to write in.
  var lists: [NSScrollView] {
    all(NSScrollView.self).filter { !($0.documentView is NSTextView) }
  }

  var talk: NSScrollView? { lists.max { $0.frame.width < $1.frame.width } }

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
    try await app.wait("the button of the computer is there") {
      app.place(of: "header.computer") != nil
    }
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
    // The store closes before its folder goes.
    await app.demo.client.quit()
  }

  /// A card that was opened whole lies beside the talk and not over it, and is there again after the lock.
  @Test func aCardOpensBesideTheTalk() async throws {
    let app = try await TestWindow("mac.draft")
    app.desk.open("post")
    try await app.settle()
    let before = app.lists.count
    app.desk.openCard()
    try await app.wait("the card is beside the talk") { app.lists.count > before }
    #expect(app.window.attachedSheet == nil && app.hasKeyboard)
    let panel = try #require(app.desk.panel)
    app.session.send(.locked)
    try await app.wait("it is gone behind the lock") {
      app.lists.count <= before && !app.desk.isReady
    }
    #expect(app.desk.stops.isEmpty)
    app.session.send(.active)
    try await app.wait("it is there again") { app.lists.count > before && app.hasKeyboard }
    #expect(app.desk.panel == panel)
    #expect(app.window.firstResponder is EntryTextView)
    app.press(TestWindow.escape.0, code: TestWindow.escape.1)
    try await app.wait("Escape puts it away") { app.desk.isPlain }
  }

  @Test func escapeInTheComposerKeepsTheDraft() async throws {
    let app = try await TestWindow()
    let before = app.lists.count
    app.desk.show(layer: Desk.computer)
    try await app.wait("the computer is beside the talk") { app.lists.count > before }
    let composer = try #require(app.window.firstResponder as? EntryTextView)
    app.press("h", code: 4)
    #expect(composer.string == "h")
    app.press(TestWindow.escape.0, code: TestWindow.escape.1)
    try await app.wait("Escape puts it away") { app.desk.isPlain }
    #expect(app.window.firstResponder === composer && composer.string == "h")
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
    func isThere(_ when: String) async throws {
      try await app.settle(.milliseconds(900))
      func moves() -> [CGFloat] {
        app.words().compactMap { text, y in read[text].map { abs($0 - y) } }
      }
      // A window that has just come back tells what is in it a little later.
      for _ in 0..<200 where moves().count < 3 { try await app.settle(.milliseconds(25)) }
      let found = moves()
      #expect(
        found.count > 2 && found.allSatisfy { $0 < 4 },
        "\(when): \(found), read \(read.keys.sorted()), there \(app.words().keys.sorted())")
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
    let sheet = try await Self.facts(in: app)
    let facts = try #require(sheet.documentView).frame.height
    #expect(facts > 200 && facts <= sheet.frame.height + 1, "\(facts) in \(sheet.frame.height)")
    try await Self.expectRuleBelow(sheet, in: app)
  }

  /// In the smallest window the largest letters leave no room for all of the facts. They scroll to their end, and the foot
  /// stays below them.
  @Test func whatDoesNotFitScrollsAboveTheFoot() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow(size: CGSize(width: 900, height: 600))
    TextSize.shared.show(2)
    let sheet = try await Self.facts(in: app)
    let facts = try #require(sheet.documentView)
    #expect(
      sheet.frame.height > 0 && facts.frame.height > sheet.frame.height + 1,
      "\(facts.frame.height) in \(sheet.frame.height)")
    // What was read changes the words of the foot, and with them the room that the facts have.
    for _ in 0..<2 {
      let end = facts.frame.height - sheet.contentView.bounds.height
      sheet.contentView.scroll(to: CGPoint(x: 0, y: end))
      sheet.reflectScrolledClipView(sheet.contentView)
      try await app.settle()
    }
    let gap = facts.frame.height - sheet.documentVisibleRect.maxY
    #expect(abs(gap) < 2, "the end is \(gap) away")
    try await Self.expectRuleBelow(sheet, in: app)
  }

  /// Opens what Mara asks to have signed, and finds what scrolls in its sheet.
  private static func facts(in app: TestWindow) async throws -> NSScrollView {
    app.desk.open("mara")
    try await app.settle()
    let before = app.all(NSScrollView.self)
    app.desk.signFirst()
    try await app.settle(.milliseconds(900))
    return try #require(app.all(NSScrollView.self).first { !before.contains($0) })
  }

  /// The way to the rule that asked stands in the foot: in the window, and below the facts.
  private static func expectRuleBelow(_ sheet: NSScrollView, in app: TestWindow) async throws {
    try await app.wait("the way to the rule is there") { app.place(of: "signing.rule") != nil }
    let rule = try #require(app.place(of: "signing.rule"), "there is only \(app.names)")
    let facts = app.window.convertToScreen(sheet.convert(sheet.bounds, to: nil))
    #expect(
      rule.height > 0 && rule.maxY <= facts.minY + 1 && app.window.frame.contains(rule),
      "\(rule) below \(facts) in \(app.window.frame)")
  }

  /// With very large letters the computer covers the talk, and its steps still stand below its picture.
  @Test func theStepsStandBelowTheScreen() async throws {
    defer { TextSize.shared.show(1) }
    let app = try await TestWindow()
    for size in [1, 2] as [CGFloat] {
      TextSize.shared.show(size)
      try await app.settle()
      let before = app.all(NSScrollView.self)
      app.desk.show(layer: Desk.computer)
      // The computer says over a line of its own what it does, and until then there are no steps.
      try await app.wait("at \(size) it says its step") { app.place(of: "computer.step") != nil }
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
    try await Self.readUp(app, by: 60)
  }

  /// Answers of one line and of twenty: the height of a row that was never drawn is a bad guess then.
  @Test func olderWordsOfAnyLengthDoNotMoveWhatIsRead() async throws {
    let app = try await TestWindow { demo in await Self.fill(demo, 600, isUneven: true) }
    try await Self.readUp(app, by: 120)
  }

  /// Begin counting pages only once the first page fills the window and the talk has let go of its end.
  private static func leaveEnd(_ app: TestWindow, _ talk: NSScrollView, by step: CGFloat)
    async throws
  {
    try await app.wait("the first page is at its end") {
      guard let height = talk.documentView?.frame.height, height > talk.contentView.bounds.height
      else { return false }
      return abs(height + talk.contentInsets.bottom - talk.documentVisibleRect.maxY) < 2
    }
    // A resize can take back the first few moves. Measure the twelve steps from the current end.
    func awayFromEnd() -> Bool {
      guard let height = talk.documentView?.frame.height else { return false }
      return height + talk.contentInsets.bottom - talk.documentVisibleRect.maxY >= 12 * step
    }
    // A talk that still follows its end can take the move back on a later frame. Stop driving
    // the scroll and require it to stay put, still twelve steps away, for the full 300 ms.
    var departure: (top: CGFloat, since: ContinuousClock.Instant)?
    var stays = false
    // Where the talk lay at each look. Without it nobody could tell a talk that is pulled back from one that drifts.
    let start = ContinuousClock.now
    var looks: [String] = []
    for _ in 0..<120 {
      let top = talk.contentView.bounds.minY
      let time = Int((ContinuousClock.now - start) / .milliseconds(1))
      looks.append("\(time) ms: \(Int(top)) of \(Int(talk.documentView?.frame.height ?? 0))")
      if !awayFromEnd() {
        departure = nil
        talk.contentView.scroll(to: CGPoint(x: 0, y: max(0, top - step)))
        talk.reflectScrolledClipView(talk.contentView)
      } else if let departure, abs(top - departure.top) < 2 {
        if ContinuousClock.now - departure.since >= .milliseconds(300) {
          stays = true
          break
        }
      } else {
        departure = (top, .now)
      }
      try await app.settle(.milliseconds(16))
    }
    try #require(
      stays && awayFromEnd(),
      "the talk never lets go of its end: \(looks.joined(separator: ", "))")
  }

  /// Scrolls up until older words came in a few times. At each look the words have gone as far as the scroll, or have
  /// stayed when it was not taken. The looks that count are those at which a page came in, so there have to be some.
  private static func readUp(_ app: TestWindow, by step: CGFloat) async throws {
    try await app.settle()
    let talk = try #require(app.talk)
    try await leaveEnd(app, talk, by: step)
    func scrollUp() async throws {
      let top = talk.contentView.bounds.minY
      // At the very top it lies a little above 0, and nothing here may push it down.
      talk.contentView.scroll(to: CGPoint(x: 0, y: min(top, max(0, top - step))))
      talk.reflectScrolledClipView(talk.contentView)
      try await app.settle(.milliseconds(16))
    }
    var last = app.words()
    var height = talk.documentView?.frame.height ?? 0
    var pages = 0
    for _ in 0..<260 {
      let top = talk.contentView.bounds.minY
      try await scrollUp()
      let now = app.words()
      let length = talk.documentView?.frame.height ?? 0
      let isPage = length > height + 1000
      if isPage { pages += 1 }
      let moves = now.compactMap { text, y in last[text].map { $0 - y } }
      #expect(
        !moves.isEmpty && moves.allSatisfy { abs($0) < 2 || abs($0 - step) < 2 },
        "\(isPage ? "a page came" : "no page") at \(top) of \(height), now \(length): \(moves)")
      last = now
      height = length
    }
    #expect(pages >= 2)
  }

  /// The key Home, right after older words came in. The talk goes to the first of them and is not pulled back.
  @Test func aJumpToTheTopAfterAPageStaysAtTheTop() async throws {
    let app = try await TestWindow { demo in await Self.fill(demo, 600) }
    try await app.settle()
    let talk = try #require(app.talk)
    try await Self.leaveEnd(app, talk, by: 60)
    func go(to y: CGFloat) async throws {
      talk.contentView.scroll(to: CGPoint(x: 0, y: y))
      talk.reflectScrolledClipView(talk.contentView)
      try await app.settle(.milliseconds(16))
    }
    func length() -> CGFloat { talk.documentView?.frame.height ?? 0 }
    /// The number of the first message in view.
    func first() -> Int? {
      app.words().keys.compactMap { words in
        Int(words.drop { !$0.isNumber }.prefix { $0.isNumber })
      }.min()
    }
    let before = length()
    try #require(before > 0)
    // Keep the last reading from before the insertion. On the first frame with the new
    // height, go straight to Home while the page can still have a correction pending.
    var last: Int?
    for _ in 0..<120 where length() < before + 1000 {
      last = first()
      try await go(to: max(0, talk.contentView.bounds.minY - 60))
    }
    let read = try #require(last)
    let pages = Int(((length() - before) / before).rounded())
    #expect(pages > 0, "no page came from \(before) to \(length()), first visible \(read)")
    try await go(to: -talk.contentInsets.top)
    try await app.settle()
    // A page has 60 messages, and what was read lay at the end of one.
    let now = try #require(first())
    #expect(now <= read - 60 * pages + 10, "from \(read) to \(now) over \(pages) pages")
  }

  static func fill(_ demo: Demo, _ count: Int, isUneven: Bool = false) async {
    let threads = await demo.daemon.threads
    guard let thread = threads.first(where: { $0.bot == "poppy" })?.id else { return }
    let start = Date(timeIntervalSinceNow: -Double(count) * 60)
    let more = " One more thing was found on the way, and it is written down here so that it stays."
    for index in 0..<count {
      let date = start + Double(index) * 60
      let isOwner = index.isMultiple(of: 3)
      let words =
        isOwner
        ? "And number \(index)?"
        : "**\(index)** is done. It took a moment, and here is what came of it, in a line or two."
          + String(repeating: more, count: isUneven ? index * 7 % 23 : 0)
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
