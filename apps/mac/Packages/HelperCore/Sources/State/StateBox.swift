import Foundation
import Synchronization

/// Where the state is kept. A failure to write leaves the old one in force.
public protocol StateStorage: Sendable {
  func load() throws -> Data?
  func save(_ data: Data) throws
}

/// The one copy of the state. A change counts only once it is stored, so a crash cannot undo what was answered.
public final class StateBox: Sendable {
  public static let damaged = HelperFailure(.toolFailed, "the state of the helper is damaged")

  private let storage: any StateStorage
  private let state: Mutex<HelperState>

  public init(storage: any StateStorage) throws {
    self.storage = storage
    var state = HelperState()
    if let data = try storage.load() {
      do {
        state = try JSONDecoder().decode(HelperState.self, from: data)
      } catch {
        // Beginning with an empty one would forget who was revoked.
        throw Self.damaged
      }
    }
    // A pairing that was under way when the helper ended has no owner's answer any more.
    let left = state.keys.filter { $0.value.state == .pending && $0.value.way == .host }
    for (id, key) in left {
      state.keys[id] = nil
      state.devices[key.deviceId] = nil
    }
    self.state = Mutex(state)
    if !left.isEmpty { try storage.save(JSONEncoder().encode(state)) }
  }

  public var now: HelperState { state.withLock { $0 } }

  /// Changes the state in one step, or not at all when `change` throws or the write fails.
  @discardableResult
  public func change<T>(_ change: (inout HelperState) throws -> T) throws -> T {
    try state.withLock { current in
      var next = current
      let result = try change(&next)
      // The memory of the rules begins with the first key that can sign one.
      if current.keys.isEmpty, !next.keys.isEmpty {
        next.policyRules = next.policyRules ?? [:]
      }
      if next != current {
        try storage.save(JSONEncoder().encode(next))
        current = next
      }
      return result
    }
  }
}
