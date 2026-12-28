import Foundation
// Who uses HelperCore has the channel and the clock with it. The programs of the bot's Mac take `HostLine` alone.
@_exported import HostLine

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
