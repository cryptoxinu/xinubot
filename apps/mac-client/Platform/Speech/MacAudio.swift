import AppKit
import CoreAudio
import XinuSpeech

/// The input and output devices of the Mac. There is no audio session here, and sound of other apps is left alone.
final class MacAudio: AudioSessionController {
  enum Problem: Error { case noMicrophone }

  private let told = AudioEvents()
  /// Set once and only read again at the end.
  nonisolated(unsafe) private let observers: [any NSObjectProtocol]
  private static let system = AudioObjectID(kAudioObjectSystemObject)

  @MainActor init() {
    let told = told
    let desk = NSWorkspace.shared.notificationCenter
    // Sleep, a closed lid, and another account on this Mac.
    let away = [
      NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
      NSWorkspace.sessionDidResignActiveNotification,
    ]
    observers =
      away.map { name in
        desk.addObserver(forName: name, object: nil, queue: nil) { _ in told.tell(.interrupted) }
      } + [
        NotificationCenter.default.addObserver(
          forName: NSApplication.didResignActiveNotification, object: nil, queue: nil
        ) { _ in told.tell(.leftFront) }
      ]
    // It lives as long as the app, so nobody takes these away again.
    Self.watch(kAudioHardwarePropertyDefaultOutputDevice) { told.tell(.routeChanged) }
    Self.watch(kAudioHardwarePropertyDevices) { told.tell(.routeChanged) }
    Self.watch(kAudioHardwarePropertyDefaultInputDevice) {
      told.tell(
        Self.device(kAudioHardwarePropertyDefaultInputDevice) == nil ? .inputLost : .inputChanged)
    }
  }

  deinit {
    for observer in observers {
      NSWorkspace.shared.notificationCenter.removeObserver(observer)
      NotificationCenter.default.removeObserver(observer)
    }
  }

  var events: AsyncStream<AudioEvent> { told.stream() }
  /// A call of another app takes no microphone away on a Mac.
  var isInCall: Bool { false }

  func beginListening() async throws {
    guard Self.device(kAudioHardwarePropertyDefaultInputDevice) != nil else {
      throw Problem.noMicrophone
    }
  }
  func endListening() async {}
  func beginSpeaking() async {}
  func endSpeaking() async {}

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
    let source = Self.number(
      kAudioDevicePropertyDataSource, of: device, in: kAudioObjectPropertyScopeOutput)
    return source == headphones ? .headphones : .open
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
    _ what: AudioObjectPropertySelector, _ act: @escaping @Sendable () -> Void
  ) {
    var address = address(what)
    AudioObjectAddPropertyListenerBlock(system, &address, .main) { _, _ in act() }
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
