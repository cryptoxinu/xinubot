import AppKit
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
  let session = MacSession(workspace: workspace, lock: lock)
  workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
  var events = session.events.makeAsyncIterator()
  #expect(await events.next() == .sleep)
  lock.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil)
  #expect(await events.next() == .locked)
}

/// A wake that overtakes its sleep would leave the cover up for good.
@Test(.timeLimit(.minutes(1))) @MainActor func whatTheSystemSaysKeepsItsOrder() async {
  let (workspace, lock) = (NotificationCenter(), NotificationCenter())
  let session = MacSession(workspace: workspace, lock: lock)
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
  let (workspace, lock) = (CountingCentre(), CountingCentre())
  var session: MacSession? = MacSession(workspace: workspace, lock: lock)
  #expect(session != nil && workspace.observers.count == 4 && lock.observers.count == 2)
  session = nil
  #expect(workspace.observers.isEmpty && lock.observers.isEmpty)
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
