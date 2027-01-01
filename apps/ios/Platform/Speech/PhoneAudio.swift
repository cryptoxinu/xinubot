import AVFAudio
import CallKit
import Synchronization
import UIKit
import XinuSpeech

/// The audio session of the phone: who has the microphone, and where sound comes out.
final class PhoneAudio: AudioSessionController {
  private let told = AudioEvents()
  private let away: Away
  private let calls: Calls
  /// Set once and only read again at the end.
  nonisolated(unsafe) private let observers: [any NSObjectProtocol]
  private static var session: AVAudioSession { .sharedInstance() }

  @MainActor init() {
    let told = told
    let away = Away(told)
    self.away = away
    calls = Calls(told)
    let center = NotificationCenter.default
    func on(_ name: Notification.Name, _ act: @escaping @Sendable (Notification) -> Void)
      -> any NSObjectProtocol
    { center.addObserver(forName: name, object: nil, queue: nil, using: act) }
    observers = [
      on(AVAudioSession.didBecomeInactiveNotification) { note in
        // The app itself ends its session after each talk, and that interrupts nothing.
        let ended =
          note.userInfo?[AVAudioSession.deactivationContextKey]
          as? AVAudioSession.DeactivationContext
        if ended?.source != .app { told.tell(.interrupted) }
      },
      on(AVAudioSession.mediaServicesWereResetNotification) { _ in told.tell(.interrupted) },
      on(AVAudioSession.routeChangeNotification) { _ in told.tell(.routeChanged) },
      on(UIApplication.didEnterBackgroundNotification) { _ in away.begins(.behind) },
      on(UIApplication.willEnterForegroundNotification) { _ in away.ends(.behind) },
      on(UIApplication.protectedDataWillBecomeUnavailableNotification) { _ in away.begins(.locked)
      },
      on(UIApplication.protectedDataDidBecomeAvailableNotification) { _ in away.ends(.locked) },
      on(UIApplication.didBecomeActiveNotification) { _ in away.returns() },
    ]
  }

  deinit { for observer in observers { NotificationCenter.default.removeObserver(observer) } }

  var events: AsyncStream<AudioEvent> { told.stream() }
  var isInCall: Bool { calls.isOn }
  var isAway: Bool { away.isAway }

  /// Over Bluetooth and USB a loudspeaker says of itself what headphones say, and the system has no word for either.
  var way: SoundWay {
    let either: Set<AVAudioSession.Port> = [
      .bluetoothA2DP, .bluetoothLE, .bluetoothHFP, .usbAudio,
    ]
    let outputs = Self.session.currentRoute.outputs
    guard let first = outputs.first else { return .open }
    if outputs.allSatisfy({ $0.portType == .headphones }) { return .headphones }
    // Of several at once nobody can say which one is worn.
    guard outputs.count == 1, either.contains(first.portType) else { return .open }
    return .unsure(SoundDevice(id: Self.address(first.uid), name: first.portName))
  }

  /// Headphones without a microphone leave that of the phone, which hears the room.
  var isMicrophoneWorn: Bool {
    let route = Self.session.currentRoute
    guard route.inputs.count == 1, let input = route.inputs.first else { return false }
    if input.portType == .headsetMic { return true }
    // One headset is both halves of the way; a microphone on the table is only one.
    return input.portType != .builtInMic
      && route.outputs.contains { Self.address($0.uid) == Self.address(input.uid) }
  }

  /// Of the same device also which part of it sounds.
  var route: String {
    Self.session.currentRoute.outputs.map { output in
      let source = output.selectedDataSource.map { " \($0.dataSourceID)" } ?? ""
      return Self.address(output.uid) + source
    }.joined(separator: ", ")
  }

  /// The same headphones end in another word for a call than for music: "…-tsco" and "…-tacl".
  private static func address(_ uid: String) -> String {
    for end in ["-tsco", "-tacl"] where uid.hasSuffix(end) {
      return String(uid.dropLast(end.count))
    }
    return uid
  }

  func beginListening() async throws {
    let session = Self.session
    try session.setCategory(
      .record, mode: .default, options: [.allowBluetoothHFP, .bluetoothHighQualityRecording])
    // Else the tick that says "listening" is not felt.
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
    try session.setActive(true)
  }

  func endListening() async {
    let session = Self.session
    // What played before goes on.
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
    // With the category for recording there would be no way out for a reply.
    try? session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
  }

  func beginSpeaking() async {
    let session = Self.session
    try? session.setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
    try? session.setActive(true)
  }

  func endSpeaking() async {
    try? Self.session.setActive(false, options: .notifyOthersOnDeactivation)
  }

  /// A call in which the owner speaks is loud unless they wear something, as they look at the page while they talk.
  func beginCall(speaks: Bool) async throws {
    let session = Self.session
    if speaks {
      try session.setCategory(
        .playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .defaultToSpeaker])
    } else {
      try session.setCategory(.playback, mode: .spokenAudio)
    }
    try session.setActive(true)
  }

  func endCall() async { await endListening() }

  /// Whether a call goes on, in the phone or in another app.
  private final class Calls: NSObject, CXCallObserverDelegate, Sendable {
    /// Set once. The system calls back on the main queue.
    nonisolated(unsafe) private let observer = CXCallObserver()
    private let state: Mutex<Bool>
    private let told: AudioEvents

    init(_ told: AudioEvents) {
      self.told = told
      state = Mutex(observer.calls.contains { !$0.hasEnded })
      super.init()
      observer.setDelegate(self, queue: nil)
    }

    var isOn: Bool { state.withLock { $0 } }

    func callObserver(_ observer: CXCallObserver, callChanged _: CXCall) {
      let isOn = observer.calls.contains { !$0.hasEnded }
      let isNew = state.withLock { state in
        defer { state = isOn }
        return state != isOn
      }
      if isNew { told.tell(.callChanged) }
    }
  }
}
