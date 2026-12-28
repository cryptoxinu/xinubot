import Foundation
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
    var isThere: Bool
  }

  private nonisolated static let key = "followedAddresses"
  private let defaults: UserDefaults
  private var last: Task<Void, Never>?

  init(defaults: UserDefaults = .standard) { self.defaults = defaults }

  /// The pairing has ended. The Mac forgets the addresses of a phone together with it.
  nonisolated static func forget(_ defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: key)
  }

  private var given: [Given] {
    get {
      defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([Given].self, from: $0) }
        ?? []
    }
    set {
      guard !newValue.isEmpty else { return Self.forget(defaults) }
      defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.key)
    }
  }

  /// Makes the Mac know the addresses of these and no others. One call after the other, so that no address arrives
  /// behind the word that takes it back.
  func settle(_ live: @escaping @MainActor () -> [Live], with mac: Mac) async {
    let work = Task { [last] in
      await last?.value
      await self.work(live(), mac)
    }
    last = work
    await work.value
  }

  private func work(_ live: [Live], _ mac: Mac) async {
    for old in given {
      let isLive = live.contains { $0.run == old.run && ($0.token ?? old.token) == old.token }
      guard !isLive, (try? await mac.unfollow(old.token)) != nil else { continue }
      given.removeAll { $0.token == old.token }
    }
    for one in live {
      guard let token = one.token, !given.contains(where: { $0.token == token && $0.isThere })
      else { continue }
      // Written down before it is said: the answer can get lost.
      given =
        given.filter { $0.token != token } + [Given(token: token, run: one.run, isThere: false)]
      guard (try? await mac.follow(one.run, token)) != nil else { continue }
      given = given.map {
        $0.token == token ? Given(token: token, run: one.run, isThere: true) : $0
      }
    }
  }
}
