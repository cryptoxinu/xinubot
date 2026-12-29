import AppKit
import Testing
import XinuDemo
import XinuFeatures
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuMac

extension WindowTests {
  private final class RecordingWindow: NSWindow {
    enum Visit { case background, key }
    var visits: [Visit] = []

    override func orderBack(_ sender: Any?) { visits.append(.background) }
    override func makeKeyAndOrderFront(_ sender: Any?) { visits.append(.key) }
  }

  private func keptWindows(defaults: UserDefaults?) -> KeptWindows {
    KeptWindows(defaults: defaults) {
      RecordingWindow(contentRect: $0, styleMask: $1, backing: .buffered, defer: false)
    }
  }

  private func showView(in app: TestWindow, title: String) async throws -> ViewId {
    let daemon = app.demo.daemon
    let thread = try #require(await daemon.threads.first { $0.bot == "poppy" }?.id)
    let id = await daemon.id("vw")
    let card = await daemon.id("crd")
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .bot,
        body: .view(ViewCard(viewId: id, rev: 1))))
    await daemon.show(KitView(id: id, rev: 1, title: title, blocks: []), card: card, in: thread)
    return id
  }

  @Test func onlyExplicitOpensTakeTheKeyboard() async throws {
    let app = try await TestWindow()
    let client = app.demo.client
    guard case .open(let workspace) = client.phase else {
      Issue.record("The demo did not open")
      return
    }
    let id = try await showView(in: app, title: "Boats")
    let windows = keptWindows(defaults: nil)
    windows.start(client: client, desk: app.desk) {}
    defer { windows.stop() }
    _ = try await workspace.now(Mutation(kind: .other, route: "POST /views/\(id)/keep"))
    try await app.wait("the screen is kept") { windows.canOpen(id) }
    windows.open(id)
    let first = try #require(windows.windows[id] as? RecordingWindow)
    #expect(first.visits == [.key])
    windows.windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification, object: first))
    #expect(app.desk.hasOtherInFront, "the keys of a talk have nothing to do there")

    app.session.send(.locked)
    try await app.wait("the kept window closes") { windows.windows.isEmpty }
    #expect(!app.desk.hasOtherInFront)
    app.session.send(.active)
    try await app.wait("the kept window returns") { windows.windows[id] != nil }
    let restored = try #require(windows.windows[id] as? RecordingWindow)
    #expect(restored.visits == [.background])
    windows.open(id)
    #expect(restored.visits == [.background, .key])
  }

  @Test func onlyKeptViewsOfThisPairingReturn() async throws {
    let app = try await TestWindow()
    let client = app.demo.client
    guard case .open(let workspace) = client.phase else {
      Issue.record("The demo did not open")
      return
    }
    let title = "Private boats to Bergen"
    let id = try await showView(in: app, title: title)

    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(
      ["device": "another", "frames": [id: ""]] as [String: Any], forKey: KeptWindows.key)
    var askedForMain = false
    var windows = keptWindows(defaults: defaults)
    windows.start(client: client, desk: app.desk) { askedForMain = true }
    defer { windows.stop() }
    windows.open(id)
    #expect(windows.windows.isEmpty)
    _ = try await workspace.now(Mutation(kind: .other, route: "POST /views/\(id)/keep"))
    try await app.wait("the screen is kept") { windows.canOpen(id) }
    #expect(windows.windows.isEmpty && defaults.object(forKey: KeptWindows.key) == nil)
    windows.open(id)
    let first = try #require(windows.windows[id] as? RecordingWindow)
    #expect(first.contentMinSize.width == 480)
    #expect(!first.isRestorable && first.title != title)
    windows.open(id)
    #expect(windows.windows[id] === first && first.visits == [.key, .key])
    app.desk.open("mara")
    app.desk.signFirst()
    try await app.wait("only the main window can sign") { app.desk.isSigning && askedForMain }
    windows.open(id)
    #expect(first.visits == [.key, .key] && first.attachedSheet == nil)
    app.desk.clear()
    try await app.wait("signing ended") { !app.desk.isSigning }
    first.setContentSize(CGSize(width: 550, height: 520))
    windows.windowDidResize(Notification(name: NSWindow.didResizeNotification, object: first))
    let saved = try #require(defaults.dictionary(forKey: KeptWindows.key))
    #expect(saved["device"] as? String == workspace.deviceId)
    #expect(saved["frames"] as? [String: String] == [id: first.frameDescriptor])
    #expect(!String(describing: saved).contains(title))

    app.session.send(.locked)
    try await app.wait("the window and its contents are gone") {
      windows.windows.isEmpty && first.contentView == nil
    }
    windows.open(id)
    #expect(windows.windows.isEmpty)
    app.session.send(.active)
    try await app.wait("the kept screen is back") { windows.windows[id] != nil }
    let restored = try #require(windows.windows[id])
    #expect(restored !== first && restored.frame.size == first.frame.size)
    windows.stop()
    windows = keptWindows(defaults: defaults)
    windows.start(client: client, desk: app.desk) {}
    try await app.wait("ids and frames alone reopen the screen") { windows.windows[id] != nil }
    let reopened = try #require(windows.windows[id] as? RecordingWindow)
    #expect(reopened.visits == [.background])
    #expect(reopened.frame.size == restored.frame.size)
    reopened.close()
    #expect(windows.windows.isEmpty && defaults.object(forKey: KeptWindows.key) == nil)
    windows.open(id)
    #expect(windows.windows.count == 1)
    guard case .open(let back) = client.phase else {
      Issue.record("The demo did not unlock")
      return
    }
    _ = try await back.now(Mutation(kind: .other, route: "DELETE /views/\(id)"))
    try await app.wait("removing it closes the window") {
      !windows.canOpen(id) && windows.windows.isEmpty
    }
    windows.open(id)
    #expect(windows.windows.isEmpty)
    _ = try await back.now(Mutation(kind: .other, route: "POST /views/\(id)/restore"))
    try await app.wait("back in the list") { windows.canOpen(id) }
    #expect(windows.windows.isEmpty)
    windows.open(id)
    await client.wipe(revoked: true)
    try await app.wait("the pairing left nothing behind") {
      windows.windows.isEmpty && defaults.object(forKey: KeptWindows.key) == nil
    }
  }
}
