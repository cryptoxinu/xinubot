import Foundation

/// The time and the waits of the helper, so that a test can move them.
public protocol HostClock: Sendable {
  func now() -> Date
  /// Moves on alone, whatever the clock of the Mac is set to.
  func sinceStart() -> SinceStart
  func sleep(seconds: Double) async throws
}

/// The seconds since the Mac started, its sleep included, and which start that was.
public struct SinceStart: Sendable, Equatable {
  public let start: String
  public let seconds: Int
  public init(start: String, seconds: Int) {
    self.start = start
    self.seconds = seconds
  }
}

public struct SystemClock: HostClock {
  public init() {}
  public func now() -> Date { Date() }
  public func sinceStart() -> SinceStart {
    var id = [UInt8](repeating: 0, count: 64)
    var size = id.count
    // Without a name for the start it counts as another one each time, which forgets nothing too early.
    let isNamed = sysctlbyname("kern.bootsessionuuid", &id, &size, nil, 0) == 0
    let start = isNamed ? String(decoding: id.prefix { $0 != 0 }, as: UTF8.self) : UUID().uuidString
    return SinceStart(
      start: start, seconds: Int(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) / 1_000_000_000))
  }
  public func sleep(seconds: Double) async throws { try await Task.sleep(for: .seconds(seconds)) }
}

extension HostClock {
  /// UTC milliseconds, as in every body that travels.
  public func millis() -> Int { Int((now().timeIntervalSince1970 * 1000).rounded()) }
}

/// Gives what `work` returns, or throws `timeout` when the time is over first. The work is then cancelled.
public func within<T: Sendable>(
  seconds: Double, _ clock: any HostClock, _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
  try await withThrowingTaskGroup(of: T.self) { group in
    group.addTask(operation: work)
    group.addTask {
      try await clock.sleep(seconds: seconds)
      throw HelperFailure(.timeout, "nobody answered in time")
    }
    defer { group.cancelAll() }
    guard let first = try await group.next() else { throw CancellationError() }
    return first
  }
}
