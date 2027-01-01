import AppKit
import Carbon.HIToolbox
import Look
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuDemo
import XinuFeatures
import XinuPlatform
import XinuSync

@testable import XinuMac

/// The app outside its main window. Nothing of it is seen on the screen, and the keys and the Services menu of the Mac that
/// runs the tests stay as they are.
extension WindowTests {
  func presence(_ app: TestWindow, isUnseen: Bool = true) async throws -> MacPresence {
    FloatingPanel.isUnseen = isUnseen
    let presence = MacPresence(
      client: app.demo.client, desk: app.desk, options: MacOptions(defaults: nil, login: .none))
    presence.start(holdsKeys: false)
    try await app.wait("the open app is known") { presence.around.open?.isKnown == true }
    return presence
  }

  // MARK: PanelLockTests

  @Test func aLockClosesBothPanelsAndLeavesTheNumber() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    let count = presence.around.needsCount
    await presence.quick.open()
    presence.menuBar.show()
    #expect(presence.quick.panel.isShown && presence.menuBar.panel.isShown)
    app.session.send(.locked)
    try await app.wait("both are closed") {
      !presence.quick.panel.isShown && !presence.menuBar.panel.isShown
    }
    #expect(presence.quick.panel.window == nil && presence.around.open == nil)
    #expect(presence.around.needsCount == count, "the number may stand there")
  }

  /// The owner is asked first. Until they say yes, what was handed over waits, and nothing opens.
  @Test func aLockedAppAsksBeforeItOpensAPanel() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    app.session.send(.locked)
    try await app.wait("locked") { presence.around.open == nil }
    app.session.set(opens: false)
    await presence.quick.open(with: .words("From a mail"))
    #expect(!presence.quick.panel.isShown && presence.around.open == nil)
    app.session.set(opens: true)
    await presence.quick.open()
    #expect(presence.quick.panel.isShown)
  }

  @Test func theEndOfThePairingLeavesNothing() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    await presence.quick.open(with: .words("From a mail"))
    await app.demo.client.wipe(revoked: true)
    try await app.wait("unpaired") { presence.around.isUnpaired }
    #expect(presence.around.open == nil && presence.around.needsCount == 0)
    #expect(!presence.quick.panel.isShown)
    var cameForward = false
    presence.mainWindow { cameForward = true }
    await presence.quick.open(with: .words("Another"))
    #expect(!presence.quick.panel.isShown && cameForward, "the window has the way to a pairing")
  }

  // MARK: MenuBarTests

  @Test func theItemSaysANumberAndNothingElse() {
    #expect(MenuBar.number(0).isEmpty && MenuBar.number(3) == " 3")
    let ears: [EarSign.Ear?] = [nil, .live, .meeting, .called, .wake]
    #expect(Set(ears.map { MenuBar.symbol($0) }).count == ears.count, "each has a sign of its own")
    #expect(MenuBar.label(1) == "Xinu Bot, 1 thing needs you")
  }

  @Test func theSettingHidesTheItem() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    presence.menuBar.start()
    try await app.wait("the item is there") { presence.menuBar.button != nil }
    presence.around.options.show(item: false)
    try await app.wait("it is gone") { presence.menuBar.button == nil }
  }

  @Test func theLastWindowRaisesTheLineOfTheLoginOnce() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    presence.lastWindowClosed()
    #expect(presence.menuBar.panel.isShown && presence.around.options.asksLogin)
  }

  // MARK: Addresses of the app

  /// The window may be closed. What the address leads to is only there.
  @Test func anAddressOpensTheWindowAndLeadsThere() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    var opened = 0
    presence.mainWindow { opened += 1 }
    app.desk.open("mara")
    let talk = try #require(app.desk.ownWindow)
    guard case .thread(let id) = talk else {
      Issue.record("No talk is open")
      return
    }
    app.desk.go(.inbox)
    presence.take(urls: [URL(string: "https://example.com")!, URL(string: "xinubot://nowhere")!])
    #expect(opened == 0, "that is no address of the app")
    presence.take(urls: [AppLink.thread(id).url])
    #expect(opened == 1)
    try await app.wait("the talk is there") { app.desk.ownWindow == talk }
  }

  // MARK: The Dock icon

  /// The system tells the app and its window of the same files. They stand in one question, each once.
  @Test func filesOnTheDockIconStandInOneQuestion() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let files = ["One.txt", "Two.txt"].map { folder.appending(path: $0) }
    for file in files { try Data("Words".utf8).write(to: file) }
    let talks = await app.demo.daemon.threads.count
    presence.take(files: files)
    for file in files { presence.take(files: [file]) }
    presence.take(files: [URL(string: "https://example.com")!])
    try await app.wait("both are there") {
      presence.around.open?.quick.fileNames == ["One.txt", "Two.txt"]
    }
    #expect(presence.quick.panel.isShown)
    #expect(await app.demo.daemon.threads.count == talks, "nothing is sent")
  }

  /// They came while the app was locked, and the owner opens it by the window.
  @Test func filesWaitForTheOwner() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    app.session.send(.locked)
    try await app.wait("locked") { presence.around.open == nil }
    app.session.set(opens: false)
    let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).txt")
    try Data("Words".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    presence.take(files: [file])
    try await app.wait("they wait") { presence.around.hasArrivals }
    #expect(!presence.quick.panel.isShown)
    app.session.set(opens: true)
    await app.demo.client.unlock()
    try await app.wait("the question is there") { presence.quick.panel.isShown }
    try await app.wait("with its file") { presence.around.open?.quick.fileNames.count == 1 }
  }

  /// Files are taken, and the system never opens one with this app by itself. Only a shared bot is the app's own.
  @Test func theAppIsOfferedForNoFileButASharedBot() throws {
    let all = try #require(
      Bundle.main.infoDictionary?["CFBundleDocumentTypes"] as? [[String: Any]])
    #expect(all.count == 2 && all.first?["LSHandlerRank"] as? String == "None")
    #expect(all.first?["LSItemContentTypes"] as? [String] == ["public.data"])
    #expect(all.last?["LSItemContentTypes"] as? [String] == ["dev.example.xinubot.bot"])
    let bot = try #require(UTType("dev.example.xinubot.bot"))
    #expect(bot.preferredFilenameExtension == "xinubot" && bot.conforms(to: .json))
  }

  @Test func aSharedBotOpensInTheWindowAndNotInAQuestion() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    // Without a file there the page only says that it cannot be read.
    let file = URL(filePath: "/Volumes/None/Airfare.xinubot")
    presence.take(files: [file])
    #expect(presence.around.client.destination == .sharedBot(.file(file)))
    #expect(!presence.quick.panel.isShown)
  }

  /// Else a bot that is let go over a field would be taken for a file.
  @Test func aDraggedBotIsNoFile() throws {
    let bot = try #require(UTType("dev.example.xinubot.dragged-bot"))
    #expect(!bot.conforms(to: .item) && !bot.conforms(to: .data) && !bot.conforms(to: .content))
  }

  // MARK: ServicesTests

  @Test func theServiceTakesTheWordsAndGivesNothingBack() throws {
    var taken: [String] = []
    let service = AskService { if case .words(let words) = $0 { taken.append(words) } }
    let board = NSPasteboard(name: NSPasteboard.Name(UUID().uuidString))
    defer { board.releaseGlobally() }
    board.clearContents()
    board.setString("Words of another app", forType: .string)
    let count = board.changeCount
    var problem: NSString = ""
    service.ask(board, userData: "", error: &problem)
    #expect(taken == ["Words of another app"] && problem.length == 0)
    #expect(board.changeCount == count)
    board.clearContents()
    board.setString(" \n", forType: .string)
    service.ask(board, userData: "", error: &problem)
    #expect(taken.count == 1 && problem.length > 0)
  }

  /// The system finds the act by these words alone.
  @Test func theServiceIsListedUnderTheNameOfItsAct() throws {
    let all = try #require(Bundle.main.infoDictionary?["NSServices"] as? [[String: Any]])
    let one = try #require(all.first)
    #expect(all.count == 1 && one["NSMessage"] as? String == "ask")
    #expect(one["NSSendTypes"] as? [String] == ["public.utf8-plain-text"])
    #expect(one["NSReturnTypes"] == nil)
    #expect(AskService { _ in }.responds(to: NSSelectorFromString("ask:userData:error:")))
  }

  // MARK: The keys from any app

  @Test func keysOfTheSystemAreKnown() {
    #expect(HotKeys.flags([.control, .option]) == UInt32(controlKey | optionKey))
    let spotlight: [String: Any] = [
      kHISymbolicHotKeyEnabled as String: true, kHISymbolicHotKeyCode as String: 49,
      kHISymbolicHotKeyModifiers as String: cmdKey,
    ]
    #expect(HotKeys.belongsToSystem(49, UInt32(cmdKey), [spotlight]))
    #expect(!HotKeys.belongsToSystem(49, UInt32(controlKey | optionKey), [spotlight]))
    let off = spotlight.merging([kHISymbolicHotKeyEnabled as String: false]) { $1 }
    #expect(!HotKeys.belongsToSystem(49, UInt32(cmdKey), [off]))
  }

  // MARK: Windows of their own

  @Test func anOwnWindowIsKeptByItsIdAndClosesWithTheLock() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func windows() -> OwnWindows {
      OwnWindows(around: presence.around, defaults: defaults) {
        SilentWindow(contentRect: $0, styleMask: $1, backing: .buffered, defer: false)
      } showMain: {
      }
    }
    let own = windows()
    own.turn(to: WindowSession(app.demo.client))
    app.desk.open("mara")
    let talk = try #require(app.desk.ownWindow)
    own.open(talk)
    own.open(.inbox)
    let first = try #require(own.windows[talk])
    own.open(talk)
    #expect(own.windows.count == 2 && own.windows[talk] === first, "one for each")
    #expect(!first.isRestorable && first.title == XinuMacApp.title)
    let saved = String(describing: defaults.dictionary(forKey: OwnWindows.key))
    own.windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification, object: first))
    #expect(app.desk.isOwnInFront, "the keys of a talk go there")
    #expect(saved.contains(talk.id) && !saved.contains("Groceries") && !saved.contains("Mara"))

    own.turn(to: .rest)
    #expect(own.windows.isEmpty && first.contentView == nil && !app.desk.isOwnInFront)
    let next = windows()
    next.turn(to: WindowSession(app.demo.client))
    #expect(Set(next.windows.keys) == [talk, .inbox], "ids alone bring them back")
    next.windows[.inbox]?.close()
    #expect(Set(next.windows.keys) == [talk])
    next.turn(to: .forget)
    #expect(next.windows.isEmpty && defaults.object(forKey: OwnWindows.key) == nil)
  }
}

private final class SilentWindow: NSWindow {
  override func orderBack(_ sender: Any?) {}
  override func makeKeyAndOrderFront(_ sender: Any?) {}
}
