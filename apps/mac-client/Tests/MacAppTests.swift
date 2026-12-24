import AppKit
import Testing

@testable import XinuMac

@Test @MainActor func appHasItsName() {
  #expect(XinuMacApp.title == "Xinu Bot")
}

/// What the system tells about sleep and the lock reaches the app. The centres are the test's own.
@Test @MainActor func theSessionFollowsTheSystem() async {
  let (workspace, lock) = (NotificationCenter(), NotificationCenter())
  let session = MacSession(workspace: workspace, lock: lock)
  try? await Task.sleep(for: .milliseconds(200))
  workspace.post(name: NSWorkspace.willSleepNotification, object: nil)
  var events = session.events.makeAsyncIterator()
  #expect(await events.next() == .sleep)
  lock.post(name: Notification.Name("com.apple.screenIsLocked"), object: nil)
  #expect(await events.next() == .locked)
}
