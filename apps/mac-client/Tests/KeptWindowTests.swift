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
  @Test func onlyKeptViewsOfThisPairingReturn() async throws {
    let app = try await TestWindow()
    let client = app.demo.client
    guard case .open(let workspace) = client.phase else {
      Issue.record("The demo did not open")
      return
    }
    let daemon = app.demo.daemon
    let thread = try #require(await daemon.threads.first { $0.bot == "poppy" }?.id)
    let id = await daemon.id("vw")
    let card = await daemon.id("crd")
    let title = "Private boats to Bergen"
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .bot,
        body: .view(ViewCard(viewId: id, rev: 1))))
    await daemon.show(KitView(id: id, rev: 1, title: title, blocks: []), card: card, in: thread)

    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(
      ["device": "another", "frames": [id: ""]] as [String: Any], forKey: KeptWindows.key)
    var visits = 0
    var askedForMain = false
    var windows = KeptWindows(defaults: defaults) { _ in visits += 1 }
    windows.start(client: client, desk: app.desk) { askedForMain = true }
    defer { windows.stop() }
    windows.open(id)
    #expect(windows.windows.isEmpty)
    _ = try await workspace.now(Mutation(kind: .other, route: "POST /views/\(id)/keep"))
    try await app.wait("the screen is kept") { windows.canOpen(id) }
    #expect(windows.windows.isEmpty && defaults.object(forKey: KeptWindows.key) == nil)
    windows.open(id)
    let first = try #require(windows.windows[id])
    #expect(first.contentMinSize.width == 480)
    #expect(!first.isRestorable && first.title != title)
    windows.open(id)
    #expect(windows.windows[id] === first && visits == 2)
    app.desk.open("mara")
    app.desk.signFirst()
    try await app.wait("only the main window can sign") { app.desk.isSigning && askedForMain }
    windows.open(id)
    #expect(visits == 2 && first.attachedSheet == nil)
    app.desk.clear()
    try await app.wait("signing ended") { !app.desk.isSigning }
    first.setContentSize(CGSize(width: 550, height: 520))
    windows.windowDidResize(Notification(name: NSWindow.didResizeNotification, object: first))
    let saved = try #require(defaults.dictionary(forKey: KeptWindows.key))
    #expect(saved["device"] as? String == workspace.deviceId)
    #expect(saved["frames"] as? [String: String] == [id: first.stringWithSavedFrame])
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
    windows = KeptWindows(defaults: defaults) { _ in }
    windows.start(client: client, desk: app.desk) {}
    try await app.wait("ids and frames alone reopen the screen") { windows.windows[id] != nil }
    let reopened = try #require(windows.windows[id])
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
