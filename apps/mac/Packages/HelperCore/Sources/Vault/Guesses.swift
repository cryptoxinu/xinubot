import Foundation
import Synchronization

/// How often a value is compared with an item. "It is the same" is an answer to a guess, and a daemon that somebody else
/// has taken over could try all codes of four figures through it. An owner does not give one thing 20 times an hour.
///
/// The times lie in the helper's own store, as whoever can end the helper would get 20 more at each start. They name
/// items and hold nothing of a value. They are counted from the start of the Mac, as whoever sets its clock forward
/// would get 20 more. After a new start the time before it is not known, so each counts as made at that start.
final class VaultGuesses: Sendable {
  static let storeName = "vault.guesses"
  static let most = 20
  static let seconds = 3600

  private struct Kept: Codable {
    var start: String
    /// The seconds since that start of each comparison of the last hour, by item.
    var times: [String: [Int]]
  }
  private struct Counted {
    var kept: Kept
    var isKept = true
  }
  private let counted = Mutex<Counted?>(nil)
  private let clock: any HostClock
  private let vault: any SecretVault

  init(clock: any HostClock, vault: any SecretVault) {
    self.clock = clock
    self.vault = vault
  }

  /// Counts one comparison, or refuses it. A refused one counts for nothing, so the hour passes. What was compared may be
  /// told only after `keep()`.
  func allows(_ item: String) throws -> Bool {
    let now = clock.sinceStart()
    return try counted.withLock { held in
      var all = try held ?? Counted(kept: stored() ?? Kept(start: now.start, times: [:]))
      if all.kept.start != now.start {
        all.kept = Kept(start: now.start, times: all.kept.times.mapValues { $0.map { _ in 0 } })
      }
      all.kept.times = all.kept.times.compactMapValues { list in
        let fresh = list.filter { now.seconds - $0 < Self.seconds }
        return fresh.isEmpty ? nil : fresh
      }
      defer { held = all }
      guard all.kept.times[item, default: []].count < Self.most else { return false }
      all.kept.times[item, default: []].append(now.seconds)
      all.isKept = false
      return true
    }
  }

  /// Writes what was counted since the last time.
  func keep() throws {
    try counted.withLock { held in
      guard let all = held, !all.isKept else { return }
      try vault.write(Self.storeName, try JSONEncoder().encode(all.kept))
      held?.isKept = true
    }
  }

  private func stored() throws -> Kept? {
    // Whoever can damage the entry can delete it as well, so a damaged one is none and stops no message.
    guard let data = try vault.read(Self.storeName) else { return nil }
    return try? JSONDecoder().decode(Kept.self, from: data)
  }
}
