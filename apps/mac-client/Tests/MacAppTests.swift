import AppKit
import Synchronization
import Testing
import XinuPlatform

@testable import XinuMac

@Test @MainActor func appHasItsName() {
  #expect(XinuMacApp.title == "Xinu Bot")
}

/// The build writes these names only when it found the pictures.
@Test func theBuiltAppHoldsItsIcon() throws {
  #expect(Bundle.main.infoDictionary?["CFBundleIconName"] as? String == "AppIcon")
  let file = try #require(Bundle.main.url(forResource: "AppIcon", withExtension: "icns"))
  let icon = try #require(NSImage(contentsOf: file))
  #expect(icon.representations.contains { $0.pixelsWide >= 256 })
}

/// What the system tells about sleep and the lock reaches the app. The centres are the test's own.
@Test @MainActor func theSessionFollowsTheSystem() async {
  let (workspace, lock) = (NotificationCenter(), NotificationCenter())
  let session = MacSession(
    workspace: workspace, lock: lock, app: NotificationCenter(), isInFront: { false })
  workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
  var events = session.events.makeAsyncIterator()
  #expect(await events.next() == .sleep)
  lock.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil)
  #expect(await events.next() == .locked)
}

/// A wake that overtakes its sleep would leave the cover up for good.
@Test(.timeLimit(.minutes(1))) @MainActor func whatTheSystemSaysKeepsItsOrder() async {
  let (workspace, lock) = (NotificationCenter(), NotificationCenter())
  let session = MacSession(
    workspace: workspace, lock: lock, app: NotificationCenter(), isInFront: { false })
  let round: [(NotificationCenter, Notification.Name, SessionEvent)] = [
    (workspace, NSWorkspace.willSleepNotification, .sleep),
    (workspace, NSWorkspace.didWakeNotification, .wake),
    (lock, Notification.Name("com.apple.screenIsLocked"), .locked),
    (lock, Notification.Name("com.apple.screenIsUnlocked"), .unlocked),
  ]
  let said = (0..<200).flatMap { _ in round }
  for (center, name, _) in said { center.post(name: name, object: nil) }
  var events = session.events.makeAsyncIterator()
  var heard: [SessionEvent] = []
  while heard.count < said.count, let event = await events.next() { heard.append(event) }
  #expect(heard == said.map(\.2))
}

/// With the session its observers go, each from the centre that it belongs to.
@Test @MainActor func theSessionLeavesNoObserverBehind() {
  let (workspace, lock, app) = (CountingCentre(), CountingCentre(), CountingCentre())
  var session: MacSession? = MacSession(
    workspace: workspace, lock: lock, app: app, input: { _ in })
  #expect(session != nil && workspace.observers.count == 4 && lock.observers.count == 2)
  #expect(app.observers.count == 3)
  session = nil
  #expect(workspace.observers.isEmpty && lock.observers.isEmpty && app.observers.isEmpty)
}

/// Behind the lock of the Mac nobody can answer the question of the app, and behind another app nobody asked for it.
@Test @MainActor func theAppAsksOnlyWhereTheOwnerIs() async {
  let (workspace, lock, app) = (NotificationCenter(), NotificationCenter(), NotificationCenter())
  let isInFront = Mutex(true)
  let session = MacSession(
    workspace: workspace, lock: lock, app: app, isInFront: { isInFront.withLock { $0 } })
  let isLocked = Notification.Name("com.apple.screenIsLocked")
  let isUnlocked = Notification.Name("com.apple.screenIsUnlocked")
  lock.post(name: isLocked, object: nil)
  workspace.post(name: NSWorkspace.didWakeNotification, object: nil)
  app.post(name: NSApplication.didBecomeActiveNotification, object: nil)
  lock.post(name: isUnlocked, object: nil)
  isInFront.withLock { $0 = false }
  lock.post(name: isLocked, object: nil)
  lock.post(name: isUnlocked, object: nil)
  app.post(name: NSApplication.didResignActiveNotification, object: nil)
  var events = session.events.makeAsyncIterator()
  var heard: [SessionEvent] = []
  while heard.last != .behind, let event = await events.next() { heard.append(event) }
  #expect(heard == [.locked, .wake, .unlocked, .active, .locked, .unlocked, .behind])
}

/// While a bot answers in a window that can be seen, the app does not close itself.
@Test @MainActor func theAppHearsWhetherItCanBeSeen() async {
  let app = NotificationCenter()
  let isSeen = Mutex(false)
  let session = MacSession(
    workspace: NotificationCenter(), lock: NotificationCenter(), app: app, isInFront: { false },
    isSeen: { isSeen.withLock { $0 } }, input: { _ in })
  let changed = NSApplication.didChangeOcclusionStateNotification
  app.post(name: changed, object: nil)
  isSeen.withLock { $0 = true }
  app.post(name: changed, object: nil)
  var events = session.events.makeAsyncIterator()
  #expect(await events.next() == .hidden)
  #expect(await events.next() == .seen)
}

/// One word a second is enough of what comes a hundred times in it.
@Test @MainActor func theOwnersHandsAreToldOnce() async {
  let app = NotificationCenter()
  let session = MacSession(
    workspace: NotificationCenter(), lock: NotificationCenter(), app: app, isInFront: { false },
    input: { touched in for _ in 0..<50 { touched() } })
  app.post(name: NSApplication.didResignActiveNotification, object: nil)
  var events = session.events.makeAsyncIterator()
  #expect(await events.next() == .input)
  #expect(await events.next() == .behind)
}

/// Xinu Host takes the offer of this app and of no other, by this name.
@Test func theAppHasTheNameThatXinuHostKnows() {
  let info = Bundle.main.infoDictionary
  #expect(Bundle.main.bundleIdentifier?.hasSuffix(".client") == true)
  #expect(info?["XinuRepository"] is String)
  let schemes = (info?["CFBundleURLTypes"] as? [[String: Any]])?.first?["CFBundleURLSchemes"]
  #expect(schemes as? [String] == ["xinubot", "xinu"])
}

/// Xinu Host is looked for by the name that its builder gave it, beside that of this app.
@Test @MainActor func theAppFindsXinuHost() {
  var asked: [String] = []
  let there = HostApp.isHere(beside: "dev.example.xinubot.client") {
    asked.append($0)
    return URL(filePath: "/Applications/Xinu Host.app")
  }
  #expect(there && asked == ["dev.example.xinubot.host"])
  #expect(!HostApp.isHere(beside: "dev.example.xinubot.client") { _ in nil })
  #expect(HostApp.isHere(beside: nil) { _ in nil })
}

/// Used on the main actor only.
private final class CountingCentre: NotificationCenter, @unchecked Sendable {
  private(set) var observers: Set<ObjectIdentifier> = []

  override func addObserver(
    forName name: NSNotification.Name?, object: Any?, queue: OperationQueue?,
    using block: @escaping @Sendable (Notification) -> Void
  ) -> any NSObjectProtocol {
    let observer = super.addObserver(forName: name, object: object, queue: queue, using: block)
    observers.insert(ObjectIdentifier(observer))
    return observer
  }

  override func removeObserver(_ observer: Any) {
    observers.remove(ObjectIdentifier(observer as AnyObject))
    super.removeObserver(observer)
  }
}
