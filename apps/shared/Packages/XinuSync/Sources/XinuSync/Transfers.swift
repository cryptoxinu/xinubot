import Foundation
import Synchronization

/// Lets a few files of the whole app go at once, in either direction, so that a Stop or an answer to a card never waits
/// behind them: the link carries 64 requests of a device at a time. The files that go up leave some places free, and one
/// is for nothing but what the owner opens, so that never waits behind their films or behind what a screen loads by
/// itself.
///
/// Nobody may prepare a transfer before its turn: a signature counts for a minute.
final class Transfers: Sendable {
  /// So many places there are, and so many of them for files that go up.
  struct Room: Sendable {
    let all: Int
    let up: Int

    static let link = Room(all: 8, up: 6)
    /// Where the system goes on with uploads while the app is away. Only those that have begun go on, so all ten parts
    /// of the largest film begin at once.
    static let system = Room(all: 12, up: 10)
  }

  /// `opened` is what the owner tapped, `unasked` what a screen loads by itself.
  enum Way: Hashable, Sendable { case up, opened, unasked }

  private struct Waiting {
    let id: UUID
    let way: Way
    let file: String
    let turn: CheckedContinuation<Void, any Error>
  }
  private struct State {
    let room: Room
    var now: [Way: Int] = [:]
    /// How many places each file has, as a large one goes in parts.
    var byFile: [String: Int] = [:]
    var waiting: [Waiting] = []

    func hasPlace(_ way: Way) -> Bool {
      guard now.values.reduce(0, +) < room.all else { return false }
      if way == .opened { return true }
      let up = now[.up, default: 0]
      return up + now[.unasked, default: 0] < room.all - 1 && (way == .unasked || up < room.up)
    }

    mutating func enter(_ way: Way, _ file: String) {
      now[way, default: 0] += 1
      byFile[file, default: 0] += 1
    }

    mutating func leave(_ way: Way, _ file: String) {
      now[way, default: 0] -= 1
      byFile[file, default: 0] -= 1
      if byFile[file] == 0 { byFile[file] = nil }
    }

    /// What the owner opened comes first, then the file with the fewest places, then who came first. So a photo does not
    /// wait for all of a film.
    mutating func next() -> Waiting? {
      let ready = waiting.indices.filter { hasPlace(waiting[$0].way) }
      let first =
        ready.first { waiting[$0].way == .opened }
        ?? ready.min {
          byFile[waiting[$0].file, default: 0] < byFile[waiting[$1].file, default: 0]
        }
      guard let first else { return nil }
      let one = waiting.remove(at: first)
      enter(one.way, one.file)
      return one
    }
  }
  private let state: Mutex<State>

  init(_ room: Room) { state = Mutex(State(room: room)) }

  /// So many wait for their turn.
  var waiting: Int { state.withLock { $0.waiting.count } }

  /// Does the work when its turn comes. Whoever is cancelled before that does not begin.
  func inTurn<T: Sendable>(
    _ way: Way, _ file: String, isolation: isolated (any Actor)? = #isolation,
    _ work: () async throws -> T
  ) async throws -> T {
    try await wait(way, file)
    defer {
      let next = state.withLock { state in
        state.leave(way, file)
        return state.next()
      }
      next?.turn.resume()
    }
    return try await work()
  }

  private func wait(
    _ way: Way, _ file: String, isolation: isolated (any Actor)? = #isolation
  ) async throws {
    let id = UUID()
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { turn in
        let isMine: Bool? = state.withLock { state in
          // Seen under the lock, so that a cancellation comes either before this or finds it waiting.
          if Task.isCancelled { return nil }
          guard state.hasPlace(way) else {
            state.waiting.append(Waiting(id: id, way: way, file: file, turn: turn))
            return false
          }
          state.enter(way, file)
          return true
        }
        switch isMine {
        case true?: turn.resume()
        case false?: break
        case nil: turn.resume(throwing: CancellationError())
        }
      }
    } onCancel: {
      let gone = state.withLock { state in
        state.waiting.firstIndex { $0.id == id }.map { state.waiting.remove(at: $0) }
      }
      gone?.turn.resume(throwing: CancellationError())
    }
  }
}
