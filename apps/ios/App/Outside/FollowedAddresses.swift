import Foundation
import Synchronization
import XinuProtocol

/// The addresses of activities that the Mac has or may have. One whose activity is gone is taken back there, also when it
/// went while the app was closed or had no connection (rule 44).
@MainActor
final class FollowedAddresses {
  /// An activity on the lock screen now. Its address comes from Apple a moment after it, and can become another one.
  struct Live: Equatable {
    let run: RunId
    let token: String?
  }
  /// The way to the Mac. Both throw when it was not possible to say or keep it now.
  struct Mac {
    let follow: @MainActor (_ run: RunId, _ token: String) async throws -> Void
    let unfollow: @MainActor (_ token: String) async throws -> Void
  }
  private struct Given: Codable, Equatable {
    let token: String
    let run: RunId
    /// The Mac has said so. Else it may have heard it all the same.
    let isThere: Bool
  }

  private nonisolated static let key = "followedAddresses"
  /// The vault can clear the defaults off the main actor. Check the pairing and write under the same lock.
  private nonisolated static let pairings = Mutex<[ObjectIdentifier: UUID]>([:])
  private let defaults: UserDefaults
  private var last: (pairing: UUID, task: Task<Void, Never>)?

  init(defaults: UserDefaults = .standard) { self.defaults = defaults }

  /// The pairing has ended. The Mac forgets the addresses of a phone together with it.
  nonisolated static func forget(_ defaults: UserDefaults = .standard) {
    pairings.withLock {
      $0[ObjectIdentifier(defaults)] = nil
      defaults.removeObject(forKey: key)
    }
  }

  private func isCurrent(_ pairing: UUID) -> Bool {
    Self.pairings.withLock { $0[ObjectIdentifier(defaults)] == pairing }
  }

  private var given: [Given] {
    defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Given].self, from: $0) }
      ?? []
  }

  private func save(_ addresses: [Given], for pairing: UUID) -> Bool {
    Self.pairings.withLock {
      guard $0[ObjectIdentifier(defaults)] == pairing else { return false }
      if addresses.isEmpty {
        defaults.removeObject(forKey: Self.key)
      } else {
        guard let data = try? JSONEncoder().encode(addresses) else { return false }
        defaults.set(data, forKey: Self.key)
      }
      return true
    }
  }

  /// Makes the Mac know the addresses of these and no others. One call after the other, so that no address arrives
  /// behind the word that takes it back.
  func settle(_ live: @escaping @MainActor () -> [Live], with mac: Mac) async {
    // Take the pairing before joining the queue. A later pairing starts a queue of its own.
    let pairing = Self.pairings.withLock { pairings in
      let id = ObjectIdentifier(defaults)
      if let current = pairings[id] { return current }
      let current = UUID()
      pairings[id] = current
      return current
    }
    let work = Task { [last] in
      if let last, last.pairing == pairing { await last.task.value }
      guard isCurrent(pairing) else { return }
      await self.work(live(), mac, pairing)
    }
    last = (pairing, work)
    await work.value
  }

  private func work(_ live: [Live], _ mac: Mac, _ pairing: UUID) async {
    for old in given {
      let isLive = live.contains { $0.run == old.run && ($0.token ?? old.token) == old.token }
      guard isCurrent(pairing) else { return }
      guard !isLive, (try? await mac.unfollow(old.token)) != nil else { continue }
      guard save(given.filter { $0.token != old.token }, for: pairing) else { return }
    }
    for one in live {
      guard let token = one.token, !given.contains(where: { $0.token == token && $0.isThere })
      else { continue }
      // Written down before it is said: the answer can get lost.
      let pending = Given(token: token, run: one.run, isThere: false)
      guard save(given.filter { $0.token != token } + [pending], for: pairing) else { return }
      guard (try? await mac.follow(one.run, token)) != nil else { continue }
      let confirmed = given.map {
        $0 == pending ? Given(token: token, run: one.run, isThere: true) : $0
      }
      guard save(confirmed, for: pairing) else { return }
    }
  }
}
