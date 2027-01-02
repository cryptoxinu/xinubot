import Foundation
import HelperCore
import Synchronization

/// It stands still until a test moves it.
public final class TestClock: HostClock {
  private struct Now {
    var time = Date(timeIntervalSince1970: 1_800_000_000)
    var ran: Double = 100_000
    var start = 1
    var waiting: [UUID: (until: Date, seconds: Double, one: CheckedContinuation<Void, any Error>)] =
      [:]
  }
  private let state = Mutex(Now())
  public init() {}
  public func now() -> Date { state.withLock { $0.time } }
  public func sinceStart() -> SinceStart {
    state.withLock { SinceStart(start: "start-\($0.start)", seconds: Int($0.ran)) }
  }

  /// Somebody sets the clock of the Mac. No time passes.
  public func set(forward seconds: Double) { state.withLock { $0.time += seconds } }

  /// The Mac starts anew, some seconds ago.
  public func restart(secondsAgo: Double = 0) {
    state.withLock {
      $0.start += 1
      $0.ran = secondsAgo
    }
  }

  /// How many wait.
  public var sleepers: Int { state.withLock { $0.waiting.count } }

  /// Whether one waits that asked for this long.
  public func waits(_ seconds: Double) -> Bool {
    state.withLock { $0.waiting.values.contains { $0.seconds == seconds } }
  }

  public func sleep(seconds: Double) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { one in
        let isOver = state.withLock { state in
          let until = state.time + seconds
          if until <= state.time || Task.isCancelled { return true }
          state.waiting[id] = (until, seconds, one)
          return false
        }
        if isOver {
          if Task.isCancelled {
            one.resume(throwing: CancellationError())
          } else {
            one.resume()
          }
        }
      }
    } onCancel: {
      state.withLock { $0.waiting.removeValue(forKey: id) }?.one.resume(
        throwing: CancellationError())
    }
  }

  public func advance(_ seconds: Double) {
    let due = state.withLock { state in
      state.time += seconds
      state.ran += seconds
      let due = state.waiting.filter { $0.value.until <= state.time }
      for id in due.keys { state.waiting[id] = nil }
      return due.values.sorted { $0.until < $1.until }
    }
    for sleeper in due { sleeper.one.resume() }
  }
}

/// Lets other tasks run until something holds. No time passes on the test clock. A test with a time limit ends the wait
/// for what never holds, and fails by that limit.
public func until(_ holds: @Sendable () -> Bool) async {
  while !holds(), !Task.isCancelled { await Task.yield() }
}
