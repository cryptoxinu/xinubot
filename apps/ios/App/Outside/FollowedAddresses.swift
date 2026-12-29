import Foundation
import Synchronization
import XinuProtocol

/// The addresses of activities that the Mac has or may have. One whose activity is gone is taken back there, also when it
/// went while the app was closed or had no connection (rule 44).
@MainActor
final class FollowedAddresses {
  /// An activity on the lock screen now. Its address comes from Apple a moment after it, and can become another one.
  struct Live: Equatable {
    let id: String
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
    /// Earlier books named the device but did not tie each address to its activity.
    let activity: String?
    /// The Mac has said so. Else it may have heard it all the same.
    let isThere: Bool
  }

  /// The device is assigned afresh when pairing. The stamp also distinguishes queues across a wipe in this process.
  struct Pairing: Equatable, Sendable {
    let device: DeviceId?
    private let stamp = UUID()

    init(device: DeviceId?) { self.device = device }
  }

  /// Keep the activity id from the tap, even before Apple gives it a token. Neither a run nor its token proves ownership.
  private struct Book: Codable {
    let device: DeviceId?
    var activities: Set<String> = []
    var given: [Given] = []
  }

  private nonisolated static let key = "followedAddresses"
  /// The vault can clear the defaults off the main actor. Check the pairing and write under the same lock.
  private nonisolated static let pairings = Mutex<[ObjectIdentifier: Pairing]>([:])
  private let defaults: UserDefaults
  private var last: Task<Void, Never>?

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    Self.pairings.withLock { _ in
      // The original [Given] has no pairing. Even a withdrawal would disclose the token to a
      // possibly different Mac. Retire it locally and let the original daemon expire it on its
      // next sweep after 7 h 45 min from registration (LONGEST_MS + FAREWELL_MS).
      guard let data = defaults.data(forKey: Self.key),
        (try? JSONDecoder().decode([Given].self, from: data)) != nil
      else { return }
      defaults.removeObject(forKey: Self.key)
    }
  }

  private nonisolated static func read(_ defaults: UserDefaults) -> Book? {
    defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Book.self, from: $0) }
  }

  /// The Mac forgets the addresses with the pairing. Capture exactly what to dismiss before another follow is possible.
  @discardableResult
  nonisolated static func forget(_ defaults: UserDefaults = .standard) -> Set<String> {
    pairings.withLock {
      let activities = read(defaults)?.activities ?? []
      $0[ObjectIdentifier(defaults)] = nil
      defaults.removeObject(forKey: key)
      return activities
    }
  }

  func pairing(for device: DeviceId?) -> Pairing {
    Self.pairings.withLock { pairings in
      let id = ObjectIdentifier(defaults)
      if let current = pairings[id], current.device == device { return current }
      let current = Pairing(device: device)
      pairings[id] = current
      return current
    }
  }

  func isCurrent(_ pairing: Pairing) -> Bool {
    Self.pairings.withLock { $0[ObjectIdentifier(defaults)] == pairing }
  }

  private func book(_ pairing: Pairing) -> Book {
    guard let kept = Self.read(defaults), kept.device == pairing.device else {
      return Book(device: pairing.device)
    }
    return kept
  }

  func activities(for pairing: Pairing) -> Set<String> { book(pairing).activities }

  private func update(_ pairing: Pairing, _ change: (inout Book) -> Void) -> Bool {
    Self.pairings.withLock {
      guard $0[ObjectIdentifier(defaults)] == pairing else { return false }
      var kept = book(pairing)
      change(&kept)
      if kept.activities.isEmpty && kept.given.isEmpty {
        defaults.removeObject(forKey: Self.key)
      } else {
        guard let data = try? JSONEncoder().encode(kept) else { return false }
        defaults.set(data, forKey: Self.key)
      }
      return true
    }
  }

  @discardableResult
  func keep(_ ids: Set<String>, for pairing: Pairing) -> Bool {
    update(pairing) { $0.activities = ids }
  }

  private func save(_ addresses: [Given], for pairing: Pairing) -> Bool {
    update(pairing) { $0.given = addresses }
  }

  /// Makes the Mac know the addresses of these and no others. It looks at all of them, so a later call ends the one before
  /// and waits until that is over: no address arrives behind the word that takes it back. What the Mac refuses or does not
  /// answer stays in the book, for the next call. Which way leads to the Mac is asked before each word: the workspace can
  /// be another one by then.
  func settle(
    _ live: @escaping @MainActor () -> [Live],
    with mac: @autoclosure @escaping @MainActor () -> Mac?, for owner: Pairing? = nil
  ) async {
    let pairing = owner ?? self.pairing(for: nil)
    let before = last
    before?.cancel()
    let work = Task {
      await before?.value
      await self.work(live, mac, pairing)
    }
    last = work
    await work.value
  }

  private func work(
    _ find: @MainActor () -> [Live], _ mac: @MainActor () -> Mac?, _ pairing: Pairing
  ) async {
    func way() -> Mac? { !Task.isCancelled && isCurrent(pairing) ? mac() : nil }
    guard way() != nil else { return }
    let live = find()
    for old in book(pairing).given {
      let isLive = live.contains { one in
        guard one.run == old.run else { return false }
        if let token = one.token { return token == old.token }
        // Another tap on the same run may still be waiting for its own token.
        return one.id == old.activity
      }
      if isLive { continue }
      guard let mac = way() else { return }
      guard (try? await mac.unfollow(old.token)) != nil else { continue }
      guard save(book(pairing).given.filter { $0.token != old.token }, for: pairing) else { return }
    }
    for one in live {
      guard let token = one.token else { continue }
      let given = book(pairing).given
      let confirmed = Given(token: token, run: one.run, activity: one.id, isThere: true)
      if given.contains(confirmed) { continue }
      guard let mac = way() else { return }
      let others = given.filter { $0.token != token }
      // A matching token on an owned activity identifies an older device-scoped registration.
      if given.contains(where: { $0.token == token && $0.run == one.run && $0.isThere }) {
        guard save(others + [confirmed], for: pairing) else { return }
        continue
      }
      // Written down before it is said: the answer can get lost.
      let pending = Given(token: token, run: one.run, activity: one.id, isThere: false)
      guard save(others + [pending], for: pairing) else { return }
      guard (try? await mac.follow(one.run, token)) != nil else { continue }
      // An answer counts, also when nobody waits for it any more.
      let updated = book(pairing).given.map { $0 == pending ? confirmed : $0 }
      guard save(updated, for: pairing) else { return }
    }
  }
}
