import Foundation
import Synchronization

/// Where the push service finds this device, as the system says it: at once, much later, or never. So nobody waits
/// for longer than the limit, and after it the next one asks the system again.
public final class PushAddress: Sendable {
  public enum Failure: Error, Equatable { case noAnswer }

  private struct State {
    var waiting: [UUID: CheckedContinuation<Data, any Error>] = [:]
    /// It came when nobody waited any more. The next one takes it.
    var late: Data?
  }
  private let state = Mutex(State())
  private let limit: Duration
  private let ask: @Sendable () -> Void

  public init(limit: Duration = .seconds(30), ask: @escaping @Sendable () -> Void) {
    (self.limit, self.ask) = (limit, ask)
  }

  public func value() async throws -> Data {
    let late = state.withLock { state in
      defer { state.late = nil }
      return state.late
    }
    if let late { return late }
    let id = UUID()
    let watch = Task { [limit] in
      try await Task.sleep(for: limit)
      end(id, Failure.noAnswer)
    }
    defer { watch.cancel() }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let isFirst = state.withLock { state in
          state.waiting[id] = continuation
          return state.waiting.count == 1
        }
        // The end may have been said before there was anybody to say it to.
        if Task.isCancelled { end(id, CancellationError()) } else if isFirst { ask() }
      }
    } onCancel: {
      end(id, CancellationError())
    }
  }

  /// What the system answered. It can also say so by itself.
  public func came(_ result: Result<Data, any Error>) {
    let all = state.withLock { state in
      defer { state.waiting = [:] }
      if state.waiting.isEmpty { state.late = try? result.get() }
      return Array(state.waiting.values)
    }
    for one in all { one.resume(with: result) }
  }

  /// The device was taken from the service, so the address leads nowhere.
  public func forget() { state.withLock { $0.late = nil } }

  private func end(_ id: UUID, _ why: any Error) {
    state.withLock { $0.waiting.removeValue(forKey: id) }?.resume(throwing: why)
  }
}
