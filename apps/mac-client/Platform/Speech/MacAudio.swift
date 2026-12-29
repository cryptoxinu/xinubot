import AppKit
import CoreAudio
import Synchronization
import XinuSpeech

/// The input and output devices of the Mac. There is no audio session here, and sound of other apps is left alone.
final class MacAudio: AudioSessionController {
  enum Problem: Error { case noMicrophone }

  private let told = AudioEvents()
  private let away: Away
  /// The outputs whose socket is watched already.
  private let watched = Mutex<Set<AudioObjectID>>([])
  /// Set once and only read again at the end.
  nonisolated(unsafe) private let observers: [(NotificationCenter, any NSObjectProtocol)]
  private static let system = AudioObjectID(kAudioObjectSystemObject)

  @MainActor init() {
    let told = told
    let away = Away(told)
    self.away = away
    func on(
      _ center: NotificationCenter, _ name: Notification.Name, _ act: @escaping @Sendable () -> Void
    ) -> (NotificationCenter, any NSObjectProtocol) {
      (center, center.addObserver(forName: name, object: nil, queue: nil) { _ in act() })
    }
    let (desk, app) = (NSWorkspace.shared.notificationCenter, NotificationCenter.default)
    let lock = DistributedNotificationCenter.default()
    observers = [
      // Sleep, a closed lid, and another account on this Mac.
      on(desk, NSWorkspace.willSleepNotification) { away.begins(.asleep) },
      on(desk, NSWorkspace.screensDidSleepNotification) { away.begins(.asleep) },
      on(desk, NSWorkspace.screensDidWakeNotification) { away.ends(.asleep) },
      on(desk, NSWorkspace.sessionDidResignActiveNotification) { away.begins(.otherAccount) },
      on(desk, NSWorkspace.sessionDidBecomeActiveNotification) { away.ends(.otherAccount) },
      // The Mac says it before the screen sleeps, and also when it does not.
      on(lock, Notification.Name("com.apple.screenIsLocked")) { away.begins(.locked) },
      on(lock, Notification.Name("com.apple.screenIsUnlocked")) { away.ends(.locked) },
      on(app, NSApplication.didResignActiveNotification) { away.begins(.behind) },
      on(app, NSApplication.didBecomeActiveNotification) { away.returns() },
    ]
    // It lives as long as the app, so nobody takes these away again.
    Self.watch(kAudioHardwarePropertyDefaultOutputDevice) { [weak self] in
      self?.watchSocket()
      told.tell(.routeChanged)
    }
    Self.watch(kAudioHardwarePropertyDevices) { told.tell(.routeChanged) }
    watchSocket()
    Self.watch(kAudioHardwarePropertyDefaultInputDevice) {
      told.tell(
        Self.device(kAudioHardwarePropertyDefaultInputDevice) == nil ? .inputLost : .inputChanged)
    }
  }

  deinit {
    for (center, observer) in observers { center.removeObserver(observer) }
  }

  var events: AsyncStream<AudioEvent> { told.stream() }
  /// A call of another app takes no microphone away on a Mac.
  var isInCall: Bool { false }
  var isAway: Bool { away.isAway }
  var isShut: Bool { away.isShut }

  func beginListening() async throws {
    guard Self.device(kAudioHardwarePropertyDefaultInputDevice) != nil else {
      throw Problem.noMicrophone
    }
  }
  func endListening() async {}
  func beginSpeaking() async {}
  func endSpeaking() async {}
  func beginCall(speaks: Bool) async throws { if speaks { try await beginListening() } }
  func endCall() async {}

  /// Headphones by wire, as the device says. Over Bluetooth a loudspeaker can say the same of itself, so there the owner
  /// has the word. What says nothing of itself is a loudspeaker.
  var way: SoundWay {
    guard let device = Self.device(kAudioHardwarePropertyDefaultOutputDevice) else { return .open }
    let transport = Self.number(kAudioDevicePropertyTransportType, of: device)
    if transport == kAudioDeviceTransportTypeBluetooth
      || transport == kAudioDeviceTransportTypeBluetoothLE
    {
      guard let id = Self.words(kAudioDevicePropertyDeviceUID, of: device) else { return .open }
      let name = Self.words(kAudioObjectPropertyName, of: device) ?? "Bluetooth"
      return .unsure(SoundDevice(id: id, name: name))
    }
    let kinds = Self.streams(of: device).compactMap {
      Self.number(kAudioStreamPropertyTerminalType, of: $0)
    }
    if kinds.contains(kAudioStreamTerminalTypeSpeaker) { return .open }
    if kinds.contains(kAudioStreamTerminalTypeHeadphones) { return .headphones }
    // The socket of the Mac: the same device plays to the loudspeaker while nothing is plugged in.
    return Self.socket(of: device) == headphones ? .headphones : .open
  }

  /// Headphones by wire that have no microphone leave that of the Mac, which hears the room.
  var isMicrophoneWorn: Bool {
    guard let input = Self.device(kAudioHardwarePropertyDefaultInputDevice),
      let output = Self.device(kAudioHardwarePropertyDefaultOutputDevice)
    else { return false }
    func transport(_ device: AudioObjectID) -> UInt32? {
      Self.number(kAudioDevicePropertyTransportType, of: device)
    }
    if input == output { return transport(input) != kAudioDeviceTransportTypeBuiltIn }
    // Over Bluetooth the two halves of a headset are two devices with one address.
    func address(_ device: AudioObjectID) -> Substring? {
      Self.words(kAudioDevicePropertyDeviceUID, of: device)?.split(separator: ":").first
    }
    let wireless = [kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE]
    guard let kind = transport(input), wireless.contains(kind) else { return false }
    return address(input) != nil && address(input) == address(output)
  }

  var route: String {
    guard let device = Self.device(kAudioHardwarePropertyDefaultOutputDevice) else { return "" }
    let id = Self.words(kAudioDevicePropertyDeviceUID, of: device) ?? String(device)
    return "\(id) \(Self.socket(of: device) ?? 0)"
  }

  private static func socket(of device: AudioObjectID) -> UInt32? {
    number(kAudioDevicePropertyDataSource, of: device, in: kAudioObjectPropertyScopeOutput)
  }

  /// Headphones that are pulled out of the Mac change the socket and not the device.
  private func watchSocket() {
    guard let device = Self.device(kAudioHardwarePropertyDefaultOutputDevice),
      watched.withLock({ $0.insert(device).inserted })
    else { return }
    let told = told
    Self.watch(
      kAudioDevicePropertyDataSource, of: device, in: kAudioObjectPropertyScopeOutput
    ) { told.tell(.routeChanged) }
  }

  /// "hdpn", as the built-in sound of a Mac names its socket.
  private let headphones: UInt32 = 0x6864_706e

  // MARK: Asking the system

  private static func address(
    _ what: AudioObjectPropertySelector,
    _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
  ) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
      mSelector: what, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  }

  private static func watch(
    _ what: AudioObjectPropertySelector, of object: AudioObjectID = system,
    in scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal,
    _ act: @escaping @Sendable () -> Void
  ) {
    var address = address(what, scope)
    AudioObjectAddPropertyListenerBlock(object, &address, .main) { _, _ in act() }
  }

  private static func number(
    _ what: AudioObjectPropertySelector, of object: AudioObjectID,
    in scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
  ) -> UInt32? {
    var address = address(what, scope)
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
    return status == noErr ? value : nil
  }

  private static func words(
    _ what: AudioObjectPropertySelector, of object: AudioObjectID
  ) -> String? {
    var address = address(what)
    var value: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
    // Whoever asks for it owns what comes back.
    return status == noErr ? value?.takeRetainedValue() as String? : nil
  }

  private static func device(_ what: AudioObjectPropertySelector) -> AudioObjectID? {
    number(what, of: system).flatMap { $0 == kAudioObjectUnknown ? nil : $0 }
  }

  private static func streams(of device: AudioObjectID) -> [AudioObjectID] {
    var address = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(device, &address, 0, nil, &size) == noErr, size > 0 else {
      return []
    }
    var all = [AudioObjectID](
      repeating: kAudioObjectUnknown, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    let status = AudioObjectGetPropertyData(device, &address, 0, nil, &size, &all)
    return status == noErr ? all : []
  }
}
