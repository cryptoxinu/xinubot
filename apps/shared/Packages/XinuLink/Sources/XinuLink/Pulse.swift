import Synchronization

/// Counts what moves, in either direction, so that slow can be told from dead.
final class Pulse: Sendable {
  private let beats = Mutex(0)
  /// What this is a part of moves with it.
  private let whole: Pulse?

  init(in whole: Pulse? = nil) { self.whole = whole }

  var count: Int { beats.withLock { $0 } }

  func beat() {
    beats.withLock { $0 += 1 }
    whole?.beat()
  }

  /// Returns once nothing has moved for so long, or when the task was cancelled. It looks that many times meanwhile, and
  /// one look later at the latest it knows.
  func still(
    for time: Duration, looks: Int, _ clock: any Clock<Duration>,
    while goesOn: () -> Bool = { true }
  ) async {
    var (last, quiet) = (count, 0)
    while quiet < looks, goesOn() {
      guard (try? await clock.sleep(for: time / looks)) != nil else { return }
      let now = count
      quiet = now == last ? quiet + 1 : 0
      last = now
    }
  }
}

/// How many are in now.
final class Present: Sendable {
  private let state = Mutex(0)
  var count: Int { state.withLock { $0 } }
  func enter() { state.withLock { $0 += 1 } }
  func leave() { state.withLock { $0 -= 1 } }
}
