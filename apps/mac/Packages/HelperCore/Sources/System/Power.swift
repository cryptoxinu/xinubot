import Foundation
import IOKit.ps
import XinuProtocol
import notify

/// How the Mac is fed, and each change of it (L85b, rule 12). Nothing runs between two changes.
public protocol PowerReading: Sendable {
  func now() -> HostPowerState
  /// One value for each change after the call. It ends with whoever reads it.
  func changes() -> AsyncStream<HostPowerState>
}

/// Of a build or a test that reads nothing: unknown, which the daemon takes for neither right nor wrong.
public struct UnreadPower: PowerReading {
  public init() {}
  public func now() -> HostPowerState { .unread }
  public func changes() -> AsyncStream<HostPowerState> { AsyncStream { $0.finish() } }
}

extension HostPowerState {
  static let unread = HostPowerState(onMains: .null, hasBattery: .null, percent: .null)

  /// The minutes that are left move all the time, and nothing hangs on them.
  func isSame(as other: HostPowerState) -> Bool {
    onMains == other.onMains && hasBattery == other.hasBattery && percent == other.percent
  }
}

/// What macOS says of one source: the battery inside, or a box beside the Mac that bridges a power cut.
struct PowerSource: Equatable {
  var isInternal: Bool
  var isPresent: Bool
  /// Nil when macOS did not say what it draws from.
  var onMains: Bool?
  var level: Int?
  var most: Int?
  var minutesLeft: Int?
}

public struct SystemPower: PowerReading {
  public init() {}

  public func now() -> HostPowerState {
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
      let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef]
    else { return .unread }
    let told = list.compactMap {
      IOPSGetPowerSourceDescription(info, $0)?.takeUnretainedValue() as? [String: Any]
    }
    // One that says nothing could be the battery.
    guard told.count == list.count else { return .unread }
    return Self.state(of: told.map(Self.source))
  }

  public func changes() -> AsyncStream<HostPowerState> {
    AsyncStream(bufferingPolicy: .bufferingNewest(1)) { stream in
      let queue = DispatchQueue(label: "xinu.power")
      var token = NOTIFY_TOKEN_INVALID
      var last = now()
      let status = notify_register_dispatch(kIOPSNotifyAnyPowerSource, &token, queue) { _ in
        let state = now()
        guard !state.isSame(as: last) else { return }
        last = state
        stream.yield(state)
      }
      guard status == UInt32(NOTIFY_STATUS_OK) else { return stream.finish() }
      stream.onTermination = { [token] _ in notify_cancel(token) }
    }
  }

  static func source(_ told: [String: Any]) -> PowerSource {
    let minutes = told[kIOPSTimeToEmptyKey] as? Int
    return PowerSource(
      isInternal: told[kIOPSTypeKey] as? String == kIOPSInternalBatteryType,
      isPresent: told[kIOPSIsPresentKey] as? Bool ?? false,
      onMains: (told[kIOPSPowerSourceStateKey] as? String).map { $0 == kIOPSACPowerValue },
      level: told[kIOPSCurrentCapacityKey] as? Int, most: told[kIOPSMaxCapacityKey] as? Int,
      // -1 while macOS still works it out.
      minutesLeft: minutes.flatMap { $0 >= 0 ? $0 : nil })
  }

  /// A Mac without a battery and without such a box has no source at all, and runs on mains as long as it runs.
  static func state(of sources: [PowerSource]) -> HostPowerState {
    let there = sources.filter(\.isPresent)
    let onMains: Nullable<Bool> =
      there.contains { $0.onMains == false }
      ? .value(false) : there.contains { $0.onMains == nil } ? .null : .value(true)
    guard let battery = there.first(where: \.isInternal) else {
      return HostPowerState(onMains: onMains, hasBattery: .value(false), percent: .null)
    }
    var percent: Nullable<Int> = .null
    if let level = battery.level, let most = battery.most, most > 0, level >= 0 {
      percent = .value(min(100, level * 100 / most))
    }
    return HostPowerState(
      onMains: onMains, hasBattery: .value(true), percent: percent,
      minutesLeft: battery.onMains == false ? battery.minutesLeft : nil)
  }
}
