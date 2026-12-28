import Foundation
import Observation
import Testing
import XinuProtocol

@testable import XinuPhone

@MainActor @Suite struct FollowDeskTests {
  private let suite = "followDesk.\(UUID().uuidString)"
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: suite)) }
  private func clean() { UserDefaults.standard.removePersistentDomain(forName: suite) }

  /// The system may still show an activity after it has been asked to end it.
  @MainActor @Observable private final class Phone {
    var device = "first"
    var shown: [FollowDesk.Shown] = []
    var messages: [String] = []
    var tokens: [String: FollowDesk.Change] = [:]
    var ends: [String: FollowDesk.Change] = [:]
    var removals: [Set<String>] = []
    let started = AsyncStream<Void>.makeStream()
    let finish = AsyncStream<Void>.makeStream()
    var hold = false

    var screen: FollowDesk.Screen {
      .init(
        shown: { self.shown },
        watch: { id, token, end in
          self.tokens[id] = token
          self.ends[id] = end
          return Task {}
        },
        remove: { ids in
          self.removals.append(ids)
          if self.hold {
            // The first request waits. Another request to end the same activity has no effect.
            guard self.removals.count == 1 else { return }
            self.started.continuation.finish()
            for await _ in self.finish.stream {}
          }
          self.shown.removeAll { ids.contains($0.id) }
        })
    }

    func desk(_ defaults: UserDefaults) -> FollowDesk {
      FollowDesk(defaults: defaults, screen: screen) {
        let device = self.device
        return (
          device,
          .init(
            follow: { self.messages.append("\(device) follow \($0) \($1)") },
            unfollow: { self.messages.append("\(device) unfollow \($0)") })
        )
      }
    }

    func follow(_ desk: FollowDesk, id: String, token: String?) {
      desk.follow("run_1", on: device) {
        self.shown.append(.init(id: id, run: "run_1", token: token))
        return id
      }
    }
  }

  @Test func followingAgainBeforeTheEndIsReportedWithdrawsTheOldAddress() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.follow(desk, id: "old", token: "aa")
    let token = try #require(phone.tokens["old"])
    let end = try #require(phone.ends["old"])
    await token()

    // The watch ends now, but the queued reconciliation cannot run until we yield the main actor.
    let ending = Task.immediate { await end() }
    #expect(desk.followed.isEmpty)
    phone.follow(desk, id: "new", token: nil)
    await ending.value
    #expect(desk.followed == ["run_1"])
    #expect(phone.messages == ["first follow run_1 aa", "first unfollow aa"])
  }

  @Test func onlyTheSameActivityMayKeepAnAddressWithoutATokenAfterRestart() async throws {
    defer { clean() }
    let phone = Phone()
    let first = phone.desk(try defaults())
    phone.follow(first, id: "old", token: "aa")
    await first.look().value
    phone.shown = [.init(id: "old", run: "run_1", token: nil)]
    await phone.desk(try defaults()).look().value
    #expect(phone.messages == ["first follow run_1 aa"])

    // It went away while the phone app was closed. A tap beats the next look.
    phone.shown = []
    let next = phone.desk(try defaults())
    phone.follow(next, id: "new", token: nil)
    await next.look().value
    #expect(next.followed == ["run_1"])
    #expect(phone.messages == ["first follow run_1 aa", "first unfollow aa"])
  }

  @Test func stopWithdrawsWhileDismissalWaitsAndTheNextFollowHasNoToken() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.follow(desk, id: "old", token: "aa")
    let token = try #require(phone.tokens["old"])
    let end = try #require(phone.ends["old"])
    await token()

    phone.hold = true
    defer { phone.finish.continuation.finish() }
    let stopping = Task.immediate { await desk.stop("run_1", on: phone.device) }
    phone.follow(desk, id: "new", token: nil)
    for await _ in phone.started.stream {}
    #expect(phone.shown.map(\.id) == ["old", "new"])
    await token()
    #expect(phone.messages == ["first follow run_1 aa", "first unfollow aa"])

    phone.finish.continuation.finish()
    await stopping.value
    await end()
    #expect(desk.followed == ["run_1"])
    #expect(phone.shown.map(\.id) == ["new"])
    phone.shown = [.init(id: "new", run: "run_1", token: "bb")]
    let fresh = try #require(phone.tokens["new"])
    await fresh()
    #expect(
      phone.messages == ["first follow run_1 aa", "first unfollow aa", "first follow run_1 bb"])
  }

  @Test func anOpenDeviceChangeReconcilesWithoutAClosedPhase() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.follow(desk, id: "old", token: "aa")
    let token = try #require(phone.tokens["old"])
    await token()
    await confirmation("the open device is observed") { changed in
      let previous = withObservationTracking {
        desk.openDevice
      } onChange: {
        changed()
      }
      #expect(previous == "first")
      phone.device = "second"
      #expect(desk.openDevice == "second")
    }
    await desk.look().value
    await token()
    #expect(desk.followed.isEmpty)
    #expect(phone.removals == [["old"]])
    #expect(phone.messages == ["first follow run_1 aa"])
  }

  @Test func anUnscopedUpgradeCannotResumeEvenAMatchingActivity() async throws {
    defer { clean() }
    let kept = try defaults()
    let legacy = #"[{"run":"run_1","token":"aa","isThere":true}]"#
    kept.set(Data(legacy.utf8), forKey: "followedAddresses")
    let phone = Phone()
    phone.device = "second"
    phone.shown = [.init(id: "old", run: "run_1", token: "aa")]
    let desk = phone.desk(kept)
    await desk.look().value
    #expect(phone.removals == [["old"]])
    #expect(desk.followed.isEmpty)
    #expect(phone.messages.isEmpty)
    #expect(kept.data(forKey: "followedAddresses") == nil)
  }

  @Test func reopeningDuringRemovalAndLateCallbacksKeepOnlyTheNewFollow() async throws {
    defer { clean() }
    let kept = try defaults()
    let phone = Phone()
    let desk = phone.desk(kept)
    phone.follow(desk, id: "old", token: "aa")
    let token = try #require(phone.tokens["old"])
    let end = try #require(phone.ends["old"])
    await token()
    #expect(phone.messages == ["first follow run_1 aa"])

    phone.hold = true
    let removal = OutsideApp.clear(defaults: kept, screen: phone.screen)
    defer { phone.finish.continuation.finish() }
    for await _ in phone.started.stream {}
    phone.device = "second"
    phone.shown[0] = .init(id: "old", run: "run_1", token: "bb")
    await desk.look().value
    await token()
    #expect(desk.followed.isEmpty)
    #expect(phone.messages == ["first follow run_1 aa"])

    phone.follow(desk, id: "new", token: "cc")
    let fresh = try #require(phone.tokens["new"])
    await fresh()
    phone.finish.continuation.finish()
    await removal.value
    await end()
    await token()
    #expect(desk.followed == ["run_1"])
    #expect(phone.shown.map(\.id) == ["new"])
    #expect(phone.messages == ["first follow run_1 aa", "second follow run_1 cc"])
  }

  @Test func removalStartingLateCannotEndANewFollow() async throws {
    defer { clean() }
    let kept = try defaults()
    let phone = Phone()
    let desk = phone.desk(kept)
    phone.follow(desk, id: "old", token: nil)
    let removal = OutsideApp.clear(defaults: kept, screen: phone.screen)
    // Still on the main actor. The removal task has not had a turn yet.
    phone.device = "second"
    let next = phone.desk(kept)
    phone.follow(next, id: "new", token: "cc")
    await removal.value
    #expect(phone.removals == [["old"]])
    #expect(phone.shown.map(\.id) == ["new"])
    await next.look().value
    #expect(phone.messages == ["second follow run_1 cc"])
  }

  @Test func relaunchAfterInterruptedRemovalDoesNotAdoptAnOldActivity() async throws {
    defer { clean() }
    let kept = try defaults()
    let phone = Phone()
    phone.follow(phone.desk(kept), id: "old", token: nil)
    // Simulate termination after synchronous erasure, before ActivityKit could do anything.
    FollowedAddresses.forget(kept)
    phone.device = "second"
    phone.shown[0] = .init(id: "old", run: "run_1", token: "aa")
    let reopened = phone.desk(try defaults())
    await reopened.look().value
    #expect(reopened.followed.isEmpty)
    #expect(phone.messages.isEmpty)
    #expect(phone.shown.isEmpty)
  }

  @Test func onlyTheCreatingPairingCanResumeAfterRelaunch() async throws {
    defer { clean() }
    let phone = Phone()
    phone.follow(phone.desk(try defaults()), id: "old", token: nil)
    phone.shown[0] = .init(id: "old", run: "run_1", token: "aa")
    let same = phone.desk(try defaults())
    await same.look().value
    #expect(same.followed == ["run_1"])
    #expect(phone.messages == ["first follow run_1 aa"])

    // Even a copy of the defaults from before erasure cannot vouch for the next pairing.
    phone.device = "second"
    phone.shown[0] = .init(id: "old", run: "run_1", token: "bb")
    let next = phone.desk(try defaults())
    await next.look().value
    #expect(next.followed.isEmpty)
    #expect(phone.messages == ["first follow run_1 aa"])
    #expect(phone.shown.isEmpty)
  }
}
