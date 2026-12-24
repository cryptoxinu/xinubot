import Foundation

/// The time and the waits of the helper, so that a test can move them.
public protocol HostClock: Sendable {
  func now() -> Date
  func sleep(seconds: Double) async throws
}

public struct SystemClock: HostClock {
  public init() {}
  public func now() -> Date { Date() }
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
