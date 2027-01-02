import AppKit
import Carbon.HIToolbox
import SwiftUI
import XinuFeatures

/// One combination of keys that the system gives to this app, whichever app is in front. No key is read for it, so it
/// needs no permission.
@MainActor
final class HotKeys {
  private static let signature: OSType = 0x584E_5542
  private var held: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private let pressed: @MainActor () -> Void

  init(pressed: @escaping @MainActor () -> Void) { self.pressed = pressed }

  isolated deinit { stop() }

  func stop() {
    letGo()
    if let handler { RemoveEventHandler(handler) }
    handler = nil
  }

  private func letGo() {
    if let held { UnregisterEventHotKey(held) }
    held = nil
  }

  /// The combination from before is let go first, for the app holds one.
  func hold(_ key: HotKey) -> MacOptions.KeyAnswer {
    listen()
    letGo()
    let flags = Self.flags(key.modifiers)
    guard !Self.belongsToSystem(key.code, flags, Self.systemKeys()) else { return .taken }
    let id = EventHotKeyID(signature: Self.signature, id: 1)
    let status = RegisterEventHotKey(
      key.code, flags, id, GetEventDispatcherTarget(), OptionBits(kEventHotKeyExclusive), &held)
    return status == noErr ? .held : .taken
  }

  private func listen() {
    guard handler == nil else { return }
    var kind = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let me = Unmanaged.passUnretained(self).toOpaque()
    InstallEventHandler(
      GetEventDispatcherTarget(),
      { _, _, me in
        guard let place = me.map({ UInt(bitPattern: $0) }) else {
          return OSStatus(eventNotHandledErr)
        }
        // The system calls it on the main thread.
        MainActor.assumeIsolated {
          guard let me = UnsafeRawPointer(bitPattern: place) else { return }
          Unmanaged<HotKeys>.fromOpaque(me).takeUnretainedValue().pressed()
        }
        return noErr
      }, 1, &kind, me, &handler)
  }

  /// Carbon has a type of the same name, so the module is named with it.
  static func flags(_ held: SwiftUI.EventModifiers) -> UInt32 {
    let all: [(SwiftUI.EventModifiers, Int)] = [
      (.command, cmdKey), (.control, controlKey), (.option, optionKey), (.shift, shiftKey),
    ]
    return all.reduce(0) { held.contains($1.0) ? $0 | UInt32($1.1) : $0 }
  }

  /// The system answers its own combinations before any app, and says nothing when one is asked for.
  static func belongsToSystem(_ code: UInt32, _ flags: UInt32, _ all: [[String: Any]]) -> Bool {
    all.contains { key in
      key[kHISymbolicHotKeyEnabled as String] as? Bool == true
        && (key[kHISymbolicHotKeyCode as String] as? NSNumber)?.uint32Value == code
        && (key[kHISymbolicHotKeyModifiers as String] as? NSNumber)?.uint32Value == flags
    }
  }

  private static func systemKeys() -> [[String: Any]] {
    var all: Unmanaged<CFArray>?
    guard CopySymbolicHotKeys(&all) == noErr else { return [] }
    return all?.takeRetainedValue() as? [[String: Any]] ?? []
  }
}

/// Listens for the next combination while the owner records one, in the windows of this app alone.
@MainActor
final class KeyRecorder {
  private var monitor: Any?
  private var watching: Task<Void, Never>?

  func start(_ options: MacOptions) {
    watching = Task { [weak self] in
      for await isOn in Observations({ options.isRecording }) {
        guard !Task.isCancelled else { return }
        self?.listen(isOn, options)
      }
    }
  }

  func stop() {
    watching?.cancel()
    watching = nil
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }

  private func listen(_ isOn: Bool, _ options: MacOptions) {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
    guard isOn else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      if event.keyCode == UInt16(kVK_Escape) {
        options.record(false)
      } else {
        options.take(Self.key(of: event))
      }
      return nil
    }
  }

  static func key(of event: NSEvent) -> HotKey {
    let pairs: [(NSEvent.ModifierFlags, SwiftUI.EventModifiers)] = [
      (.command, .command), (.control, .control), (.option, .option), (.shift, .shift),
    ]
    let held = pairs.reduce(into: SwiftUI.EventModifiers()) {
      if event.modifierFlags.contains($1.0) { $0.insert($1.1) }
    }
    return HotKey(code: UInt32(event.keyCode), held: held, name: name(of: event))
  }

  private static let names: [Int: String] = [
    kVK_Space: "Space", kVK_Return: "↩", kVK_Tab: "⇥", kVK_Delete: "⌫",
    kVK_LeftArrow: "←", kVK_RightArrow: "→", kVK_UpArrow: "↑", kVK_DownArrow: "↓",
    kVK_F1: "F1", kVK_F2: "F2", kVK_F3: "F3", kVK_F4: "F4", kVK_F5: "F5", kVK_F6: "F6",
    kVK_F7: "F7", kVK_F8: "F8", kVK_F9: "F9", kVK_F10: "F10", kVK_F11: "F11", kVK_F12: "F12",
  ]

  /// The letter without what is held, as it stands on the key.
  private static func name(of event: NSEvent) -> String {
    names[Int(event.keyCode)] ?? event.characters(byApplyingModifiers: [])?.uppercased() ?? "?"
  }
}
