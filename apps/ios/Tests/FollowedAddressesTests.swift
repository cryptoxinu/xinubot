import Foundation
import Testing
import XinuProtocol

@testable import XinuPhone

/// The addresses of what is followed on the lock screen, and what the Mac hears of them (rule 44).
@MainActor @Suite struct FollowedAddressesTests {
  private struct NoWay: Error {}
  private typealias Live = FollowedAddresses.Live

  private struct Pause {
    let heard = AsyncStream<Void>.makeStream()
    let answer = AsyncStream<Void>.makeStream()
  }

  /// Notes what it is told. Without a way it keeps nothing, as when neither the Mac nor the outbox can be reached.
  @MainActor private final class Mac {
    var isThere = true
    var said: [String] = []
    /// It hears this and its answer gets lost.
    var losesAnswer = false
    var pause: Pause?

    var way: FollowedAddresses.Mac {
      .init(
        follow: { run, token in try await self.hear("follow \(run) \(token)") },
        unfollow: { token in try await self.hear("unfollow \(token)") })
    }
    private func hear(_ words: String) async throws {
      guard isThere else { throw NoWay() }
      said.append(words)
      if let pause {
        self.pause = nil
        pause.heard.continuation.finish()
        for await _ in pause.answer.stream {}
      }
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
    await addresses.settle({ [Live(id: "a1", run: "run_1", token: nil)] }, with: mac.way)
    #expect(mac.said.isEmpty)
    for _ in 0..<2 {
      await addresses.settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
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
      .settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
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
    await addresses.settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    mac.losesAnswer = false
    await addresses.settle({ [] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa"])
  }

  @Test func anotherAddressTakesThePlaceOfTheFirst() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    await addresses.settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    await addresses.settle({ [Live(id: "a1", run: "run_1", token: "bb")] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa", "follow run_1 bb"])
  }

  /// Two things happen at once: what the later one finds is said last.
  @Test func oneAfterTheOther() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    async let first: Void = addresses.settle(
      { [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    async let second: Void = addresses.settle({ [] }, with: mac.way)
    _ = await (first, second)
    await addresses.settle({ [] }, with: mac.way)
    let follows = mac.said.count { $0.hasPrefix("follow") }
    #expect(follows == mac.said.count - follows, "no address is left at the Mac")
  }

  /// The first call hangs. The next one does not wait for it to go through all addresses, and says none twice.
  @Test func aLaterCallEndsTheOneBefore() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    let live = [
      Live(id: "a1", run: "run_1", token: "aa"), Live(id: "a2", run: "run_2", token: "bb"),
    ]
    let pause = Pause()
    mac.pause = pause
    let first = Task { await addresses.settle({ live }, with: mac.way) }
    for await _ in pause.heard.stream {}
    // Nobody ever lets the first one go.
    let next = Mac()
    await addresses.settle({ live }, with: next.way)
    await first.value
    #expect(mac.said == ["follow run_1 aa"])
    #expect(next.said == ["follow run_2 bb"])
  }

  @Test func whatWasRefusedIsToldAgainOnlyWithTheNextCall() async throws {
    defer { clean() }
    let (mac, addresses) = (Mac(), FollowedAddresses(defaults: try defaults()))
    let live = [
      Live(id: "a1", run: "run_1", token: "aa"), Live(id: "a2", run: "run_2", token: "bb"),
    ]
    mac.losesAnswer = true
    await addresses.settle({ live }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "follow run_2 bb"])
    mac.losesAnswer = false
    for _ in 0..<2 { await addresses.settle({ live }, with: mac.way) }
    #expect(mac.said.count == 4)
  }

  @Test func anUpgradeRetiresUnscopedWithdrawalsWithoutSendingThem() async throws {
    defer { clean() }
    let kept = try defaults()
    // The original array held neither a device nor an activity, including for lost replies.
    let legacy = """
      [{"run":"run_1","token":"aa","isThere":true},{"run":"run_2","token":"bb","isThere":false}]
      """
    kept.set(Data(legacy.utf8), forKey: "followedAddresses")
    let addresses = FollowedAddresses(defaults: kept)
    let mac = Mac()
    let pairing = addresses.pairing(for: "second")
    await addresses.settle({ [] }, with: mac.way, for: pairing)
    #expect(mac.said.isEmpty)
    #expect(kept.data(forKey: "followedAddresses") == nil)
  }

  @Test func anOlderPairedBookKeepsOnlyAnIdentifiedAddressAcrossRestart() async throws {
    defer { clean() }
    let kept = try defaults()
    let book = """
      {"device":"first","activities":["new"],"given":[
        {"run":"run_1","token":"aa","isThere":true},
        {"run":"run_1","token":"bb","isThere":true}
      ]}
      """
    kept.set(Data(book.utf8), forKey: "followedAddresses")
    let mac = Mac()
    let first = FollowedAddresses(defaults: kept)
    let pairing = first.pairing(for: "first")
    await first.settle(
      { [Live(id: "new", run: "run_1", token: "bb")] }, with: mac.way, for: pairing)
    #expect(mac.said == ["unfollow aa"])

    let next = FollowedAddresses(defaults: try defaults())
    await next.settle(
      { [Live(id: "new", run: "run_1", token: nil)] }, with: mac.way,
      for: next.pairing(for: "first"))
    #expect(mac.said == ["unfollow aa"])
  }

  @Test func withdrawalSurvivesANewTapAndAConnectionLoss() async throws {
    defer { clean() }
    let mac = Mac()
    let first = FollowedAddresses(defaults: try defaults())
    await first.settle({ [Live(id: "old", run: "run_1", token: "aa")] }, with: mac.way)
    mac.isThere = false
    await first.settle({ [Live(id: "new", run: "run_1", token: nil)] }, with: mac.way)
    mac.isThere = true
    let next = FollowedAddresses(defaults: try defaults())
    await next.settle({ [Live(id: "new", run: "run_1", token: nil)] }, with: mac.way)
    #expect(mac.said == ["follow run_1 aa", "unfollow aa"])
  }

  @Test func theEndOfThePairingForgetsThem() async throws {
    defer { clean() }
    let mac = Mac()
    let kept = try defaults()
    await FollowedAddresses(defaults: kept)
      .settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    #expect(!(kept.persistentDomain(forName: suite) ?? [:]).isEmpty)
    FollowedAddresses.forget(kept)
    #expect((kept.persistentDomain(forName: suite) ?? [:]).isEmpty)
  }

  @Test func forgettingStopsTheSecondAddressAndTheQueuedCall() async throws {
    defer { clean() }
    let kept = try defaults()
    let addresses = FollowedAddresses(defaults: kept)
    let (mac, pause) = (Mac(), Pause())
    mac.pause = pause
    let first = Task {
      await addresses.settle(
        { [Live(id: "a1", run: "run_1", token: "aa"), Live(id: "a2", run: "run_2", token: "bb")] },
        with: mac.way)
    }
    for await _ in pause.heard.stream {}
    // Reach the wait behind the first call before ending the pairing.
    let queued = Task.immediate {
      await addresses.settle({ [Live(id: "a3", run: "run_3", token: "cc")] }, with: mac.way)
    }
    FollowedAddresses.forget(kept)
    pause.answer.continuation.finish()
    await first.value
    await queued.value
    #expect(mac.said == ["follow run_1 aa"])
    #expect((kept.persistentDomain(forName: suite) ?? [:]).isEmpty)

    let next = Mac()
    await addresses.settle({ [Live(id: "a4", run: "run_4", token: "dd")] }, with: next.way)
    await FollowedAddresses(defaults: kept).settle({ [] }, with: next.way)
    #expect(next.said == ["follow run_4 dd", "unfollow dd"])
  }

  @Test func aLateAnswerCannotConfirmAnAddressForTheNextPairing() async throws {
    defer { clean() }
    let kept = try defaults()
    let addresses = FollowedAddresses(defaults: kept)
    let (mac, pause) = (Mac(), Pause())
    mac.pause = pause
    let old = Task {
      await addresses.settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    }
    for await _ in pause.heard.stream {}
    FollowedAddresses.forget(kept)
    let next = Mac()
    next.losesAnswer = true
    let current = FollowedAddresses(defaults: kept)
    await current.settle({ [Live(id: "a2", run: "run_2", token: "aa")] }, with: next.way)
    pause.answer.continuation.finish()
    await old.value
    next.losesAnswer = false
    await current.settle({ [Live(id: "a2", run: "run_2", token: "aa")] }, with: next.way)
    #expect(next.said == ["follow run_2 aa", "follow run_2 aa"])
  }

  @Test func aLateWithdrawalCannotEraseAnAddressForTheNextPairing() async throws {
    defer { clean() }
    let kept = try defaults()
    let addresses = FollowedAddresses(defaults: kept)
    let (mac, pause) = (Mac(), Pause())
    await addresses.settle({ [Live(id: "a1", run: "run_1", token: "aa")] }, with: mac.way)
    mac.pause = pause
    let old = Task { await addresses.settle({ [] }, with: mac.way) }
    for await _ in pause.heard.stream {}
    FollowedAddresses.forget(kept)
    let next = Mac()
    await FollowedAddresses(defaults: kept)
      .settle({ [Live(id: "a2", run: "run_2", token: "aa")] }, with: next.way)
    pause.answer.continuation.finish()
    await old.value
    await FollowedAddresses(defaults: kept).settle({ [] }, with: next.way)
    #expect(next.said == ["follow run_2 aa", "unfollow aa"])
  }
}
