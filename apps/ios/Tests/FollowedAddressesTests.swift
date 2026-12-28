import Foundation
import Testing
import XinuProtocol

@testable import XinuPhone

/// The addresses of what is followed on the lock screen, and what the Mac hears of them (rule 44).
@MainActor @Suite struct FollowedAddressesTests {
  private struct NoWay: Error {}
  private typealias Live = FollowedAddresses.Live

  /// Notes what it is told. Without a way it keeps nothing, as when neither the Mac nor the outbox can be reached.
  @MainActor private final class Mac {
    var isThere = true
    var said: [String] = []
    /// It hears this and its answer gets lost.
    var losesAnswer = false

    var way: FollowedAddresses.Mac {
      .init(
        follow: { run, token in try self.hear("follow \(run) \(token)") },
        unfollow: { token in try self.hear("unfollow \(token)") })
    }
    private func hear(_ words: String) throws {
      guard isThere else { throw NoWay() }
      said.append(words)
      if losesAnswer { throw NoWay() }
    }
  }

  private let suite = "followed.\(UUID().uuidString)"
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: suite)) }
  private func clean() { UserDefaults.standard.removePersistentDomain(forName: suite) }

  @Test func eachIsSaidOnceAndTakenBackWhenItIsGone() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    // Apple has not given the address yet.
    await addresses.settle({ [Live(run: "run_1", token: nil)] }, with: mac.way)
    #expect(mac.said.isEmpty)
    for _ in 0..<2 {
      await addresses.settle({ [Live(run: "run_1", token: "aa")] }, with: mac.way)
    }
    #expect(mac.said == ["follow run_1 aa"])
    for _ in 0..<2 { await addresses.settle({ [] }, with: mac.way) }
    #expect(mac.said == ["follow run_1 aa", "unfollow aa"])
  }

  /// It was swiped away while the app was closed, or stopped without a way to keep that. The next start says it.
  @Test func whatCouldNotBeSaidIsSaidAfterTheNextStart() async throws {
    defer { clean() }
    let mac = Mac()
    await FollowedAddresses(defaults: try defaults())
      .settle({ [Live(run: "run_1", token: "aa")] }, with: mac.way)
    mac.isThere = false
    await FollowedAddresses(defaults: try defaults()).settle({ [] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa"])
    mac.isThere = true
    await FollowedAddresses(defaults: try defaults()).settle({ [] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa"])
  }

  /// The Mac may have an address that it never confirmed.
  @Test func afterALostAnswerItIsTakenBackToo() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    mac.losesAnswer = true
    await addresses.settle({ [Live(run: "run_1", token: "aa")] }, with: mac.way)
    mac.losesAnswer = false
    await addresses.settle({ [] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa"])
  }

  @Test func anotherAddressTakesThePlaceOfTheFirst() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    await addresses.settle({ [Live(run: "run_1", token: "aa")] }, with: mac.way)
    await addresses.settle({ [Live(run: "run_1", token: "bb")] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa", "follow run_1 bb"])
  }

  /// Two things happen at once: what the later one finds is said last.
  @Test func oneAfterTheOther() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    async let first: Void = addresses.settle(
      { [Live(run: "run_1", token: "aa")] }, with: mac.way)
    async let second: Void = addresses.settle({ [] }, with: mac.way)
    _ = await (first, second)
    await addresses.settle({ [] }, with: mac.way)
    let follows = mac.said.count { $0.hasPrefix("follow") }
    #expect(follows == mac.said.count - follows, "no address is left at the Mac")
  }

  @Test func theEndOfThePairingForgetsThem() async throws {
    defer { clean() }
    let mac = Mac()
    let kept = try defaults()
    await FollowedAddresses(defaults: kept)
      .settle({ [Live(run: "run_1", token: "aa")] }, with: mac.way)
    #expect(!(kept.persistentDomain(forName: suite) ?? [:]).isEmpty)
    FollowedAddresses.forget(kept)
    #expect((kept.persistentDomain(forName: suite) ?? [:]).isEmpty)
  }
}
