import AppKit
import DaemonHost
import HelperCore
import HelperTestSupport
import PermissionGuide
import SwiftUI
import Synchronization
import Testing

@testable import XinuHost

/// macOS behind the window: what it was asked, and what it gives. Nothing here reaches the real one.
private final class QuietMac: Sendable {
  struct Now {
    var states: [String: PermissionState] = [:]
    var asked: [String] = []
    var opened: [String] = []
    var reads = 0
    var switched: [String] = []
    var memory = GuideMemory()
  }
  let now = Mutex(Now())
  let clock = TestClock()

  var registry: PermissionRegistry {
    var all = PermissionRegistry()
    for row in PermissionRow.all {
      all.register(
        row,
        PermissionProbe {
          self.now.withLock { now in
            now.reads += 1
            return now.states[row.id] ?? (row.needsRestart ? .missing : .notAsked)
          }
        },
        PermissionRequest(
          ask: {
            self.now.withLock { now in
              now.asked.append(row.id)
              if !row.needsRestart { now.states[row.id] = .granted }
            }
          }, openSettings: { self.now.withLock { $0.opened.append(row.id) } }))
    }
    return all
  }

  @MainActor func guide(
    _ installed: Set<String>, restart: @escaping @MainActor @Sendable () async -> Void = {}
  ) -> GuideModel {
    GuideModel(
      registry, installed: installed,
      GuideParts(
        load: { self.now.withLock { $0.memory } },
        save: { new in self.now.withLock { $0.memory = new } },
        isOn: { name in self.now.withLock { $0.switched.contains(name) } },
        turnOn: { name in
          self.now.withLock { $0.switched.append(name) }
          return true
        }, turnOff: { _ in true }, clock: clock, comesBack: { true }, restart: restart))
  }
}

/// The real tool ends this app too, so here it comes back and says that something may still run.
private struct ComesBack: StopTool {
  func noted() async {}
  func goOn() {}
  func verdict() async -> Bool { false }
}

/// The window "Permissions" as it is on the screen of a Mac: it is opened, and its buttons are pressed where they stand.
@Suite("guide.window", .serialized) @MainActor struct GuideWindowTests {
  /// A window with the page in it, which presses what an owner would find by its name.
  @MainActor private final class Shown {
    let window: NSWindow
    init(_ view: some View) {
      window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 640, height: 2_400), styleMask: [.titled],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let host = NSHostingView(rootView: view)
      window.contentView = host
      window.makeKeyAndOrderFront(nil)
      host.layoutSubtreeIfNeeded()
      // SwiftUI names its elements only where assistive technology asks for them, once the view is drawn.
      NSApplication.shared.perform(
        NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: true as NSNumber,
        with: "AXEnhancedUserInterface")
      RunLoop.main.run(until: .now.addingTimeInterval(0.2))
    }
    func close() {
      window.contentView = nil
      window.close()
    }

    /// The elements of SwiftUI answer as the protocol says, and do not say that they are of it. A plain cast finds none.
    private static func element(_ one: Any) -> (any NSAccessibilityProtocol)? {
      let one = one as AnyObject
      let asks = ["accessibilityIdentifier", "accessibilityChildren", "accessibilityPerformPress"]
      guard asks.allSatisfy({ one.responds(to: NSSelectorFromString($0)) }) else { return nil }
      return unsafeBitCast(one, to: (any NSAccessibilityProtocol).self)
    }

    func find(_ id: String) -> (any NSAccessibilityProtocol)? {
      func look(_ all: [Any]) -> (any NSAccessibilityProtocol)? {
        for one in all.compactMap(Self.element) {
          if one.accessibilityIdentifier() == id { return one }
          if let inside = look(one.accessibilityChildren() ?? []) { return inside }
        }
        return nil
      }
      window.layoutIfNeeded()
      return look(window.contentView?.accessibilityChildren() ?? [])
    }
    func press(_ id: String) async throws {
      try await appears(id)
      let button = try #require(find(id))
      #expect(button.accessibilityPerformPress(), "\(id) takes no press")
    }
    func appears(_ id: String) async throws {
      try await eventually("\(id) is there") { self.find(id) != nil }
    }
  }

  private static func eventually(_ what: String, _ holds: () -> Bool) async throws {
    for _ in 0..<200 {
      if holds() { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    Issue.record("never: \(what)")
    throw CancellationError()
  }

  private func host() throws -> (HostModel, URL) {
    let data = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    var outside = Assembly.Outside(vault: MemoryVault(), storage: MemoryStorage())
    (outside.data, outside.commands, outside.launchd) = (data, NoCommands(), NoLaunchd())
    return (try Assembly(config: testConfig, outside: outside).model, data)
  }

  /// `guide.only_the_button`: the open window reads and asks nothing. One press asks for that one thing.
  @Test func onlyTheButtonAsks() async throws {
    let (model, data) = try host()
    defer { try? FileManager.default.removeItem(at: data) }
    let mac = QuietMac()
    let guide = mac.guide(["apple.calendar", "apple.contacts", "desktop"])
    let shown = Shown(PermissionsWindow(model: model, guide: guide) {})
    defer { shown.close() }
    try await shown.appears("guide.calendars")
    #expect(guide.lines.count == 6)
    // The window came to the front, and is left and entered again.
    shown.window.resignKey()
    shown.window.becomeKey()
    try await Self.eventually("it has looked") { mac.now.withLock { $0.reads >= 6 } }
    #expect(mac.now.withLock { $0.asked.isEmpty && $0.opened.isEmpty && $0.switched.isEmpty })

    try await shown.press("guide.calendars")
    try await Self.eventually("it is allowed") {
      guide.lines.first { $0.id == "calendars" }?.isDone == true
    }
    #expect(mac.now.withLock { $0.asked } == ["calendars"])
    #expect(mac.now.withLock { $0.opened.isEmpty && $0.switched == ["apple.calendar"] })
  }

  /// `guide.stop_in_restart`: Stop is pressed while the new start is under way. The app is not left, nothing starts again,
  /// and the window says so.
  @Test func stopDuringTheNewStartLeavesEverythingStopped() async throws {
    let (model, data) = try host()
    defer { try? FileManager.default.removeItem(at: data) }
    let mac = QuietMac()
    var hasLeft = false
    var isAnswered = false
    let guide = mac.guide(["desktop"]) {
      // As the app does it: the question of a Stop goes first.
      await model.startAnew(
        { while !isAnswered { try? await Task.sleep(for: .milliseconds(20)) } }, { hasLeft = true })
    }
    let shown = Shown(
      PermissionsWindow(model: model, guide: guide) {
        Task {
          await model.stopEverything { ComesBack() }
          isAnswered = true
        }
      })
    defer { shown.close() }
    for id in ["accessibility", "screen"] {
      try await shown.press("guide.\(id)")
      // macOS does not say what became of its question, so the row looks for its minute.
      while guide.lines.contains(where: { $0.act == .wait }) || !isAsked(mac, id) {
        mac.clock.advance(1)
        try await Task.sleep(for: .milliseconds(5))
      }
    }
    try await shown.press("guide.restart")
    try await Self.eventually("it is under way") { guide.restart == .going }
    try await shown.press("guide.stop")
    try await Self.eventually("it is stopped") { model.isStopped && guide.restart != .going }
    #expect(!hasLeft, "a Stop goes before the new start")
    #expect(shown.find("guide.restart") == nil && shown.find("guide.stop") == nil)
    // What is needed still is, once the owner has started it from the menu.
    #expect(guide.restart == .failed)
  }
  private func isAsked(_ mac: QuietMac, _ id: String) -> Bool {
    mac.now.withLock { $0.asked.contains(id) }
  }
}
