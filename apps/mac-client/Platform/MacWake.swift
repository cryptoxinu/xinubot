import AppKit
import XinuFeatures
import XinuSpeechSystem

/// Listening for the name of a bot on this Mac: the microphone, the sleep and the lock of the Mac.
@MainActor
final class MacWake {
  let desk: WakeDesk
  private var watching: [(NotificationCenter, any NSObjectProtocol)] = []

  init() {
    let hold = Listening()
    desk = WakeDesk(
      gear: WakeGear(
        source: MacMeetingSource(isInBackground: true), writer: SystemNameWriter(),
        reader: SystemCallReader(), microphone: SystemMicrophone(),
        openSettings: { MacSettings.openMicrophone() },
        staysAwake: { hold.keep($0) }),
      options: WakeOptions(defaults: .standard))
  }

  /// Nobody is heard while the Mac is locked, sleeps, shows nothing, or belongs to another account.
  func start() {
    guard watching.isEmpty else { return }
    let workspace = NSWorkspace.shared.notificationCenter
    let lock = DistributedNotificationCenter.default()
    let names: [(NotificationCenter, Notification.Name, WakeDesk.Hold, Bool)] = [
      (workspace, NSWorkspace.willSleepNotification, .asleep, true),
      (workspace, NSWorkspace.screensDidSleepNotification, .asleep, true),
      (workspace, NSWorkspace.screensDidWakeNotification, .asleep, false),
      (workspace, NSWorkspace.didWakeNotification, .asleep, false),
      (workspace, NSWorkspace.sessionDidResignActiveNotification, .otherAccount, true),
      (workspace, NSWorkspace.sessionDidBecomeActiveNotification, .otherAccount, false),
      (lock, Notification.Name("com.apple.screenIsLocked"), .locked, true),
      (lock, Notification.Name("com.apple.screenIsUnlocked"), .locked, false),
    ]
    watching = names.map { center, name, why, isOn in
      let observer = center.addObserver(forName: name, object: nil, queue: .main) { [desk] _ in
        MainActor.assumeIsolated { desk.hold(why, isOn) }
      }
      return (center, observer)
    }
    let active = NotificationCenter.default.addObserver(
      forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { [desk] _ in MainActor.assumeIsolated { desk.again() } }
    watching.append((.default, active))
    desk.start()
  }

  func stop() async {
    for (center, observer) in watching { center.removeObserver(observer) }
    watching = []
    await desk.stop()
  }
}

/// Without a window the system would put the app to rest, and nobody would hear the name. The Mac may still fall asleep.
@MainActor
private final class Listening {
  private var hold: (any NSObjectProtocol)?

  func keep(_ isOn: Bool) {
    if isOn, hold == nil {
      hold = ProcessInfo.processInfo.beginActivity(
        options: .userInitiatedAllowingIdleSystemSleep, reason: "Listening for a name")
    } else if !isOn, let hold {
      ProcessInfo.processInfo.endActivity(hold)
      self.hold = nil
    }
  }
}
