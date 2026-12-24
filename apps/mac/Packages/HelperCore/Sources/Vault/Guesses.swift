import Foundation
import Synchronization

/// How often a value is compared with an item. "It is the same" is an answer to a guess, and a daemon that somebody else
/// has taken over could try all codes of four figures through it. An owner does not give one thing 20 times an hour.
final class VaultGuesses: Sendable {
  static let most = 20
  static let seconds: Double = 3600

  private let times = Mutex<[String: [Date]]>([:])
  private let clock: any HostClock

  init(clock: any HostClock) { self.clock = clock }

  /// Counts one comparison, or refuses it. A refused one counts for nothing, so the hour passes.
  func allows(_ item: String) -> Bool {
    let now = clock.now()
    return times.withLock { times in
      times = times.compactMapValues { list in
        let fresh = list.filter { now.timeIntervalSince($0) < Self.seconds }
        return fresh.isEmpty ? nil : fresh
      }
      guard times[item, default: []].count < Self.most else { return false }
      times[item, default: []].append(now)
      return true
    }
  }
}
