import Foundation
import HelperCore
import Synchronization

/// Work on a disk that may hang. A call of the system cannot be ended, so whoever asked goes on without it after a while,
/// and no window ever stands still.
final class DiskLook: Sendable {
  static let patience: Double = 20
  static let queue = DispatchQueue(
    label: "xinu.backup.look", qos: .userInitiated, attributes: .concurrent)

  private let clock: any HostClock
  private let queue: DispatchQueue
  private let isBusy = Mutex(false)

  init(_ clock: any HostClock, on queue: DispatchQueue = DiskLook.queue) {
    (self.clock, self.queue) = (clock, queue)
  }

  /// What the owner has asked for.
  func ask<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
    try await inTime { Result(catching: work) }
  }

  /// What a window asks again and again. While the call before hangs, no other one joins it.
  func glance<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
    let isFree = isBusy.withLock { busy in
      defer { busy = true }
      return !busy
    }
    guard isFree else { throw PlaceFault.silent }
    return try await inTime { [self] in
      defer { isBusy.withLock { $0 = false } }
      return Result(catching: work)
    }
  }

  private func inTime<T: Sendable>(
    _ work: @escaping @Sendable () -> Result<T, any Error>
  ) async throws -> T {
    let (answers, sink) = AsyncStream.makeStream(
      of: Result<T, any Error>.self, bufferingPolicy: .bufferingOldest(1))
    queue.async { sink.yield(work()) }
    let ending = Task { [clock] in
      guard (try? await clock.sleep(seconds: Self.patience)) != nil else { return }
      sink.yield(.failure(PlaceFault.silent))
    }
    defer { ending.cancel() }
    for await answer in answers { return try answer.get() }
    throw CancellationError()
  }
}
