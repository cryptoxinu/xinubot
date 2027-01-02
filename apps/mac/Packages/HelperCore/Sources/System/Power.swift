import Foundation
import IOKit.ps
import Synchronization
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
      && source == other.source
  }
}

/// What macOS says of one source: the battery inside, or a box beside the Mac that bridges a power cut.
struct PowerSource: Equatable {
  /// Nil when macOS did not say what it is, or whether it is there.
  var isInternal: Bool?
  var isPresent: Bool?
  /// Nil when macOS did not say what it draws from.
  var onMains: Bool?
  var level: Int?
  var most: Int?
  var minutesLeft: Int?

  /// Nil when macOS did not say it, or said what cannot be.
  var percent: Int? {
    guard let level, let most, most > 0, level >= 0 else { return nil }
    return min(100, level * 100 / most)
  }
}

public struct SystemPower: PowerReading {
  public init() {}

  /// The number of the last reading. It goes by a clock that only rises until the Mac starts anew, so that the numbers of
  /// the next Xinu Host are higher than those of this one.
  private static let last = Mutex(0)

  /// One reading after the other, each with its number: the order of the numbers is that in which they were taken.
  static func numbered(_ read: () -> HostPowerState) -> HostPowerState {
    last.withLock { last in
      last = max(last + 1, Int(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1000))
      var state = read()
      state.n = last
      return state
    }
  }

  public func now() -> HostPowerState { Self.numbered(Self.read) }

  private static func read() -> HostPowerState {
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
      let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef]
    else { return .unread }
    let told = list.compactMap {
      IOPSGetPowerSourceDescription(info, $0)?.takeUnretainedValue() as? [String: Any]
    }
    // One that says nothing could be the battery.
    guard told.count == list.count else { return .unread }
    return state(of: told.map(source))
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
      isInternal: (told[kIOPSTypeKey] as? String).map { $0 == kIOPSInternalBatteryType },
      isPresent: told[kIOPSIsPresentKey] as? Bool,
      onMains: (told[kIOPSPowerSourceStateKey] as? String).map { $0 == kIOPSACPowerValue },
      level: told[kIOPSCurrentCapacityKey] as? Int, most: told[kIOPSMaxCapacityKey] as? Int,
      // -1 while macOS still works it out.
      minutesLeft: minutes.flatMap { $0 >= 0 ? $0 : nil })
  }

  /// A Mac without a battery and without such a box has no source at all, and runs on mains as long as it runs.
  static func state(of sources: [PowerSource]) -> HostPowerState {
    // One of which that was not said could be the battery, so nothing is known.
    guard
      sources.allSatisfy({ $0.isPresent != nil && ($0.isPresent == false || $0.isInternal != nil) })
    else { return .unread }
    let there = sources.filter { $0.isPresent == true }
    let onMains: Nullable<Bool> =
      there.contains { $0.onMains == false }
      ? .value(false) : there.contains { $0.onMains == nil } ? .null : .value(true)
    let battery = there.first { $0.isInternal == true }
    // Of two boxes the emptier one counts, and one that does not say its level could be that.
    let boxes = there.filter { $0.isInternal == false }
    let box = boxes.first { $0.percent == nil } ?? boxes.min { $0.percent ?? 0 < $1.percent ?? 0 }
    guard let feeds = battery ?? box else {
      return HostPowerState(onMains: onMains, hasBattery: .value(false), percent: .null)
    }
    return HostPowerState(
      onMains: onMains, hasBattery: .value(battery != nil),
      percent: feeds.percent.map(Nullable.value) ?? .null,
      source: battery == nil ? .ups : .battery,
      minutesLeft: feeds.onMains == false ? feeds.minutesLeft : nil)
  }
}
