import Darwin
import Foundation
import SystemConfiguration

/// What macOS notes of each connection, by its own store. It only reads: nothing is sent and no permission is asked for.
/// Used by one at a time (`SystemNetwork` holds a lock around it).
final class SystemNotes: @unchecked Sendable {
  /// Whether the cable or Wi-Fi is up, and the address on it. The store has a word for each change of them, also for one that
  /// was over before somebody looked.
  static let watched = "State:/Network/Interface/en[0-9]+/(Link|IPv4)"
  private static let services = "State:/Network/Service/[^/]+/IPv4"

  private let store: SCDynamicStore?
  private var slept: Double

  init(watching pattern: String = SystemNotes.watched) {
    let store = SCDynamicStoreCreate(nil, "xinu.network" as CFString, nil, nil)
    let isWatching = store.map { SCDynamicStoreSetNotificationKeys($0, nil, [pattern] as CFArray) }
    self.store = isWatching == true ? store : nil
    slept = Self.asleep()
  }

  /// Whether a connection broke since somebody asked last. Nil when the system does not say.
  func hasBroken() -> Bool? {
    // Asleep, this Mac may have been carried elsewhere.
    let slept = Self.asleep()
    defer { self.slept = slept }
    guard let store, let changed = SCDynamicStoreCopyNotifiedKeys(store) else { return nil }
    return CFArrayGetCount(changed) > 0 || slept - self.slept > 1
  }

  /// The hardware address that the router answered with when the connection came up.
  func hardware(of router: NetworkAddress, on interface: String) -> [UInt8]? {
    guard let store,
      let all = SCDynamicStoreCopyMultiple(store, nil, [Self.services] as CFArray)
        as? [String: [String: Any]]
    else { return nil }
    return Self.hardware(of: router, on: interface, in: Array(all.values))
  }

  static func hardware(
    of router: NetworkAddress, on interface: String, in notes: [[String: Any]]
  ) -> [UInt8]? {
    let found = notes.compactMap { note -> [UInt8]? in
      guard note["InterfaceName"] as? String == interface else { return nil }
      if note["ARPResolvedIPAddress"] as? String == router.text,
        let said = (note["ARPResolvedHardwareAddress"] as? String).flatMap(bytes)
      {
        return said
      }
      // Its other place: "IPv4.Router=…;IPv4.RouterHardwareAddress=…".
      let signature = (note["NetworkSignature"] as? String ?? "").split(separator: ";")
      func value(_ name: String) -> String? {
        signature.first { $0.hasPrefix("\(name)=") }.map { String($0.dropFirst(name.count + 1)) }
      }
      guard value("IPv4.Router") == router.text else { return nil }
      return value("IPv4.RouterHardwareAddress").flatMap(bytes)
    }
    // Two services on one interface that do not agree say nothing.
    return Set(found).count == 1 ? found[0] : nil
  }

  private static func bytes(_ text: String) -> [UInt8]? {
    let parts = text.split(separator: ":", omittingEmptySubsequences: false)
    let bytes = parts.compactMap { $0.count <= 2 ? UInt8($0, radix: 16) : nil }
    return parts.count == 6 && bytes.count == 6 ? bytes : nil
  }

  /// Seconds that this Mac has slept since it was started: one clock goes on then, and the other does not.
  private static func asleep() -> Double {
    Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9
      - Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e9
  }
}
