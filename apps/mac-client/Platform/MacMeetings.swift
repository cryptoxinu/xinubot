import AppKit
import CryptoKit
import XinuFeatures
import XinuSecurity
import XinuSpeech
import XinuSpeechSystem

/// The notes of a meeting on this Mac: the microphone, what the Mac plays, the sealed folder for what was heard, and the
/// sleep of the Mac.
@MainActor
final class MacMeetings {
  /// For the system's own ways in, which know no window. Nil in a test and in a demo.
  private(set) static weak var desk: MeetingDesk?

  let desk: MeetingDesk
  private var following: Task<Void, Never>?
  private var watching: [(NotificationCenter, any NSObjectProtocol)] = []

  init(spool: @escaping @MainActor @Sendable () throws -> MeetingSpool) {
    let awake = Awake()
    desk = MeetingDesk(
      gear: MeetingGear(
        source: SystemMeetingSource(), writer: SystemMeetingWriter(),
        microphone: SystemMicrophone(), spool: spool,
        openSettings: { MacSettings.openMicrophone() }, keepsAwake: { awake.keep($0) }),
      options: MeetingOptions(defaults: .standard))
    Self.desk = desk
  }

  private enum Turn { case sleeps, wakes }

  /// Every turn waits for the one before, so that a wake never overtakes its sleep.
  func start() {
    guard following == nil else { return }
    let (turns, told) = AsyncStream<Turn>.makeStream()
    let workspace = NSWorkspace.shared.notificationCenter
    let names: [(NotificationCenter, Notification.Name, Turn)] = [
      (workspace, NSWorkspace.willSleepNotification, .sleeps),
      (workspace, NSWorkspace.didWakeNotification, .wakes),
      // Behind the lock the Keychain is shut, and what broke off could not be read.
      (.default, NSApplication.didBecomeActiveNotification, .wakes),
    ]
    watching = names.map { center, name, turn in
      (center, center.addObserver(forName: name, object: nil, queue: nil) { _ in told.yield(turn) })
    }
    following = Task { [desk] in
      for await turn in turns {
        switch turn {
        case .sleeps: await desk.sleep()
        case .wakes: await desk.wake()
        }
      }
    }
  }

  /// The app quits. What was heard is on the disk when this returns, and a meeting goes on when the app is there again.
  func stop() async {
    following?.cancel()
    for (center, observer) in watching { center.removeObserver(observer) }
    watching = []
    await desk.sleep()
  }
}

/// While notes are taken the Mac does not fall asleep by itself. A lid that is closed still puts it to sleep.
@MainActor
private final class Awake {
  private var hold: (any NSObjectProtocol)?

  func keep(_ isOn: Bool) {
    if isOn, hold == nil {
      hold = ProcessInfo.processInfo.beginActivity(
        options: [.userInitiated, .idleSystemSleepDisabled], reason: "Taking notes of a meeting")
    } else if !isOn, let hold {
      ProcessInfo.processInfo.endActivity(hold)
      self.hold = nil
    }
  }
}

/// The pages of System Settings that this app leads to.
enum MacSettings {
  @MainActor static func openMicrophone() {
    let page = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
    if let settings = URL(string: page) { NSWorkspace.shared.open(settings) }
  }
}

extension MacVault {
  /// Beside the store of the pairing, so that it goes with it, and sealed with a key made of the same one.
  @MainActor func meetings() throws -> MeetingSpool {
    guard persistent else { return MeetingSpool(folder: nil, seal: OpenSeal()) }
    return MeetingSpool(
      folder: folder.appending(path: "Meetings", directoryHint: .isDirectory),
      seal: MeetingSeal(try key()))
  }
}

struct MeetingSeal: SoundSeal {
  private let key: SymmetricKey

  init(_ store: Data) {
    key = HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: store), info: Data("xinu-bot meetings".utf8),
      outputByteCount: 32)
  }

  func seal(_ data: Data) throws -> Data { try ChaChaPoly.seal(data, using: key).combined }
  func open(_ data: Data) throws -> Data {
    try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key)
  }
}

/// For what stays in memory only.
struct OpenSeal: SoundSeal {
  func seal(_ data: Data) -> Data { data }
  func open(_ data: Data) -> Data { data }
}
