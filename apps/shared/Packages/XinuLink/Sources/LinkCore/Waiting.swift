import Foundation
import Synchronization

/// A value that comes once, for any number of waiters. A waiter whose task is cancelled gets `whenCancelled`.
public final class Once<Value: Sendable>: Sendable {
  private struct State {
    var value: Value?
    var waiting: [UUID: CheckedContinuation<Value?, Never>] = [:]
    /// Cancelled before they began to wait.
    var early: Set<UUID> = []
  }
  private let state = Mutex(State())

  public init() {}

  public var value: Value? { state.withLock { $0.value } }

  /// False when there was one already.
  @discardableResult
  public func set(_ value: Value) -> Bool {
    let waiting: [CheckedContinuation<Value?, Never>]? = state.withLock { state in
      guard state.value == nil else { return nil }
      state.value = value
      defer { state.waiting = [:] }
      return Array(state.waiting.values)
    }
    for one in waiting ?? [] { one.resume(returning: value) }
    return waiting != nil
  }

  /// Nil when the task that waits was cancelled.
  public func wait() async -> Value? {
    let id = UUID()
    return await withTaskCancellationHandler {
      await withCheckedContinuation { one in
        let now: (isOver: Bool, value: Value?) = state.withLock { state in
          if let value = state.value { return (true, value) }
          if state.early.remove(id) != nil { return (true, nil) }
          state.waiting[id] = one
          return (false, nil)
        }
        if now.isOver { one.resume(returning: now.value) }
      }
    } onCancel: {
      let one = state.withLock { state in
        let one = state.waiting.removeValue(forKey: id)
        if one == nil && state.value == nil { state.early.insert(id) }
        return one
      }
      one?.resume(returning: nil)
    }
  }
}

/// The last value and each change, for any number of listeners.
public final class Told<Value: Sendable & Equatable>: Sendable {
  private struct State {
    var value: Value
    var isOver = false
    var listeners: [UUID: AsyncStream<Value>.Continuation] = [:]
  }
  private let state: Mutex<State>

  public init(_ value: Value) { state = Mutex(State(value: value)) }

  public var value: Value { state.withLock { $0.value } }

  public func set(_ value: Value) {
    state.withLock { state in
      guard !state.isOver, state.value != value else { return }
      state.value = value
      for one in state.listeners.values { one.yield(value) }
    }
  }

  /// The present value comes first. A listener that is slow gets the newest one only.
  public func values() -> AsyncStream<Value> {
    let (stream, one) = AsyncStream.makeStream(of: Value.self, bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    one.onTermination = { [weak self] _ in
      self?.state.withLock { _ = $0.listeners.removeValue(forKey: id) }
    }
    let isOver = state.withLock { state in
      one.yield(state.value)
      if !state.isOver { state.listeners[id] = one }
      return state.isOver
    }
    // Not under the lock, which the end of a listener takes itself.
    if isOver { one.finish() }
    return stream
  }

  public func end() {
    let listeners = state.withLock { state in
      state.isOver = true
      defer { state.listeners = [:] }
      return Array(state.listeners.values)
    }
    for one in listeners { one.finish() }
  }
}

/// Runs `work` for so long at most and lets go of it afterwards, also when it takes no notice of a cancellation, as the
/// calls of the library do. What such a call still brings is given to `late`. Throws `LinkError.noAnswer` at the end of
/// the time, and `CancellationError` when the caller was cancelled.
public func limited<T: Sendable>(
  _ limit: Duration, _ clock: any Clock<Duration> = ContinuousClock(),
  late: @escaping @Sendable (T) -> Void = { _ in },
  _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
  let first = Once<Result<T, any Error>>()
  let worker = Task {
    let result: Result<T, any Error>
    do { result = .success(try await work()) } catch { result = .failure(error) }
    if !first.set(result), case .success(let value) = result { late(value) }
  }
  let timer = Task {
    guard (try? await clock.sleep(for: limit)) != nil else { return }
    if first.set(.failure(LinkError.noAnswer)) { worker.cancel() }
  }
  defer { timer.cancel() }
  guard let result = await first.wait() else {
    if first.set(.failure(CancellationError())) {
      worker.cancel()
    } else if case .success(let value)? = first.value {
      late(value)
    }
    throw CancellationError()
  }
  return try result.get()
}
