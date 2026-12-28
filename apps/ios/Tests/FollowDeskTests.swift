import Foundation
import Observation
import Synchronization
import Testing
import XinuDemo
import XinuProtocol
import XinuStore

@testable import XinuPhone
@testable import XinuSync

@MainActor @Suite struct FollowDeskTests {
  private let suite = "followDesk.\(UUID().uuidString)"
  private func defaults() throws -> UserDefaults { try #require(UserDefaults(suiteName: suite)) }
  private func clean() { UserDefaults.standard.removePersistentDomain(forName: suite) }

  @MainActor private final class Link: ActivityConnection {
    let deviceId: DeviceId
    var onActivityConnection: FollowDesk.Change?

    init(_ device: DeviceId) { deviceId = device }
  }

  /// The system may still show an activity after it has been asked to end it.
  @MainActor @Observable private final class Phone {
    var workspace = Link("first")
    var device: DeviceId {
      get { workspace.deviceId }
      set { workspace = Link(newValue) }
    }
    var live = true
    var trying = false
    var refuses = false
    var attempts = 0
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
        return .init(
          workspace: self.workspace, isTryOut: self.trying,
          mac: .init(
            follow: {
              self.attempts += 1
              guard self.live, !self.refuses else { throw CancellationError() }
              self.messages.append("\(device) follow \($0) \($1)")
            },
            unfollow: { self.messages.append("\(device) unfollow \($0)") })
        )
      }
    }

    func follow(_ desk: FollowDesk, id: String, token: String?, run: RunId = "run_1") {
      desk.follow(run, on: device) {
        self.shown.append(.init(id: id, run: run, token: token))
        return id
      }
    }
  }

  @Test func aPendingAddressReturnsAfterASnapshotWhileTheLinkStaysLive() async throws {
    defer { clean() }
    let demo = try await Demo(.empty)
    await demo.client.start()
    await demo.client.unlock()
    guard case .open(let workspace) = demo.client.phase else {
      Issue.record("The paired phone did not open")
      return
    }
    try #require(await workspace.isLive(within: .seconds(5), while: { true }))
    let phone = Phone()
    phone.device = workspace.deviceId
    let desk = FollowDesk(client: demo.client, defaults: try defaults(), screen: phone.screen)
    let daemon = demo.daemon
    func registrations() async -> [FakeDaemon.Seen] {
      await daemon.seen.filter { $0.path == "/push/register" }
    }
    await daemon.turn {
      $0.refusals["/push/register"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    phone.follow(desk, id: "old", token: "aa")
    await desk.look().value
    let first = await registrations()
    try #require(first.count == 1)

    // No new token, tap, foreground visit or visible change of link to prompt another look.
    let changed = Mutex(false)
    let before = withObservationTracking {
      workspace.link
    } onChange: {
      changed.withLock { $0 = true }
    }
    let generation = try await workspace.store.link().snapshotGeneration
    try await workspace.store.askForSnapshot()
    await daemon.turn {
      $0.refusals["/push/register"] = nil
      $0.cut(TransportError.closed(4409))
    }
    let limit = ContinuousClock.now + .seconds(5)
    while await registrations().count == 1, ContinuousClock.now < limit { await Task.yield() }
    let sent = await registrations()
    #expect(try await workspace.store.link().snapshotGeneration == generation + 1)
    #expect(desk.followed == ["run_1"])
    #expect(before.isLive && workspace.link == before)
    let linkChanged = changed.withLock { $0 }
    #expect(!linkChanged)
    #expect(sent.map(\.greeting) == [first[0].greeting, first[0].greeting + 1])
    for request in sent {
      let body = try JSONDecoder().decode(JSONObject.self, from: request.body)
      #expect(request.device == workspace.deviceId)
      #expect(body["kind"] == .string("live_activity"))
      #expect(body["runId"] == .string("run_1"))
      #expect(body["token"] == .string("aa"))
    }
    await workspace.close()
  }

  @Test func twoSnapshotsBehindAHeldRegistrationRetryOnlyOnTheLatestConnection() async throws {
    try await holdAcrossSnapshots(twoPending: false)
  }

  @Test func aSupersededRetryLeavesTheSecondAddressForTheLatestConnection() async throws {
    try await holdAcrossSnapshots(twoPending: true)
  }

  enum EarlierReply: Sendable { case refused, accepted, lost, lateCallback }

  @Test(arguments: [EarlierReply.refused, .accepted, .lost, .lateCallback])
  func aRetryCannotSendThroughAnUnfinishedRecovery(_ earlier: EarlierReply) async throws {
    defer { clean() }
    let demo = try await Demo(.empty)
    let daemon = demo.daemon
    await daemon.turn { $0.holds = "/hello" }
    await demo.client.start()
    await demo.client.unlock()
    guard case .open(let workspace) = demo.client.phase else {
      await daemon.letGo()
      Issue.record("The paired phone did not open")
      return
    }
    let late = AsyncStream<Void>.makeStream()
    var callbacks: [Task<Void, Never>] = []
    func waitFor(_ count: Int, held: Int) async throws {
      let limit = ContinuousClock.now + .seconds(5)
      while ContinuousClock.now < limit {
        if callbacks.count == count, await daemon.waiting == held { return }
        await Task.yield()
      }
      try #require(callbacks.count == count)
      try #require(await daemon.waiting == held)
    }
    func tokens() async throws -> [String] {
      struct Registration: Decodable { let token: String }
      let sent = await daemon.seen.filter { $0.path == "/push/register" }
      return try sent.map {
        try JSONDecoder().decode(Registration.self, from: $0.body).token
      }
    }
    do {
      let phone = Phone()
      phone.device = workspace.deviceId
      let desk = FollowDesk(client: demo.client, defaults: try defaults(), screen: phone.screen)
      await desk.look().value
      phone.follow(desk, id: "old", token: "aa")
      phone.follow(desk, id: "other", token: "bb", run: "run_2")
      let connected = try #require(workspace.onActivityConnection)
      workspace.onActivityConnection = {
        let delay = earlier == .lateCallback && callbacks.isEmpty
        let callback = Task {
          if delay { for await _ in late.stream {} }
          await connected()
        }
        callbacks.append(callback)
        await callback.value
      }
      let refusal = ErrorBody(code: .conflict, message: "", retryable: false)
      await daemon.turn {
        $0.letGo()
        if earlier != .lateCallback { $0.holds = "/push/register" }
        if earlier == .accepted || earlier == .lost {
          if earlier == .lost { $0.lostRoutes["/push/register"] = 1 }
          let other = $0.beside
          $0.beside = { method, path, body in
            if path == "/push/register" { return Data("{}".utf8) }
            return try other?(method, path, body)
          }
        } else {
          $0.refusals["/push/register"] = refusal
        }
      }
      let held = earlier == .lateCallback ? 0 : 1
      try await waitFor(1, held: held)
      try await workspace.store.askForSnapshot()
      await daemon.turn {
        $0.holds = "/snapshot?"
        $0.cut(TransportError.closed(4409))
      }
      try await waitFor(1, held: held + 1)
      // Release both requests, but keep the new connection short of its live callback.
      await daemon.turn {
        $0.letGo()
        $0.holds = "/state?"
      }
      if earlier != .lateCallback { await callbacks[0].value }
      try await waitFor(1, held: 1)
      #expect(workspace.link.isLive)
      #expect(try await tokens() == (earlier == .lateCallback ? [] : ["aa"]))
      await daemon.turn {
        $0.refusals["/push/register"] = refusal
        $0.letGo()
      }
      try await waitFor(2, held: 0)
      await callbacks[1].value
      // A callback that reaches the desk only now still belongs to the old connection.
      late.continuation.finish()
      await callbacks[0].value
      let retryFirst = earlier == .refused || earlier == .lost
      let expected = retryFirst ? ["aa", "aa", "bb"] : ["aa", "bb"]
      #expect(try await tokens() == expected)
      #expect(desk.followed == ["run_1", "run_2"])
    } catch {
      late.continuation.finish()
      await daemon.letGo()
      await workspace.close()
      throw error
    }
    await workspace.close()
  }

  private func holdAcrossSnapshots(twoPending: Bool) async throws {
    defer { clean() }
    let kept = try defaults()
    let demo = try await Demo(.empty)
    let daemon = demo.daemon
    await daemon.turn { $0.holds = "/hello" }
    await demo.client.start()
    await demo.client.unlock()
    guard case .open(let workspace) = demo.client.phase else {
      await daemon.letGo()
      Issue.record("The paired phone did not open")
      return
    }
    let phone = Phone()
    phone.device = workspace.deviceId
    let desk = FollowDesk(client: demo.client, defaults: kept, screen: phone.screen)
    await desk.look().value
    phone.follow(desk, id: "old", token: "aa")
    if twoPending { phone.follow(desk, id: "other", token: "bb", run: "run_2") }

    // Observe each real callback after it has joined the queue, and keep its handle to drain it.
    var callbacks: [Task<Void, Never>] = []
    do {
      let connected = try #require(workspace.onActivityConnection)
      workspace.onActivityConnection = {
        let callback = Task.immediate { await connected() }
        callbacks.append(callback)
        await callback.value
      }
      await daemon.turn {
        $0.letGo()
        if !twoPending { $0.holds = "/push/register" }
        $0.refusals["/push/register"] = ErrorBody(code: .conflict, message: "", retryable: false)
      }
      if twoPending {
        // Refuse both initial registrations. Hold the first address on the next real retry.
        let deadline = ContinuousClock.now + .seconds(5)
        while callbacks.isEmpty, ContinuousClock.now < deadline { await Task.yield() }
        let initial = try #require(callbacks.first)
        await initial.value
        let refused = await daemon.seen.filter { $0.path == "/push/register" }
        try #require(refused.count == 2)
        await daemon.turn { $0.holds = "/push/register" }
        try await workspace.store.askForSnapshot()
        await daemon.cut(TransportError.closed(4409))
      }
      let limit = ContinuousClock.now + .seconds(5)
      while await daemon.waiting == 0, ContinuousClock.now < limit { await Task.yield() }
      try #require(await daemon.waiting == 1)
      let held = twoPending ? 2 : 1
      try #require(callbacks.count == held)
      for expected in (held + 1)...(held + 2) {
        try await workspace.store.askForSnapshot()
        await daemon.cut(TransportError.closed(4409))
        let deadline = ContinuousClock.now + .seconds(5)
        while callbacks.count < expected, ContinuousClock.now < deadline { await Task.yield() }
        try #require(callbacks.count == expected)
        try #require(await daemon.waiting == 1)
      }
    } catch {
      await daemon.letGo()
      await workspace.close()
      throw error
    }
    await daemon.letGo()
    for callback in callbacks { await callback.value }
    let sent = await daemon.seen.filter { $0.path == "/push/register" }
    await workspace.close()
    let first = try #require(sent.first).greeting
    if twoPending {
      let tokens = try sent.map {
        try JSONDecoder().decode(JSONObject.self, from: $0.body)["token"]
      }
      #expect(
        tokens == [.string("aa"), .string("bb"), .string("aa"), .string("aa"), .string("bb")])
      #expect(sent.map(\.greeting) == [first, first, first + 1, first + 3, first + 3])
      #expect(desk.followed == ["run_1", "run_2"])
    } else {
      #expect(sent.map(\.greeting) == [first, first + 2])
      #expect(desk.followed == ["run_1"])
    }
  }

  @Test func aReplacedWorkspaceKeepsItsReplyButSendsNoMoreAddresses() async throws {
    defer { clean() }
    let phone = Phone()
    var sent: [String] = []
    let desk = FollowDesk(defaults: try defaults(), screen: phone.screen) {
      .init(
        workspace: phone.workspace, isTryOut: false,
        mac: .init(
          follow: { _, token in
            sent.append("follow \(token)")
            if token == "aa" { phone.workspace = Link(phone.device) }
          },
          unfollow: { token in
            sent.append("unfollow \(token)")
            if token == "aa" { phone.workspace = Link(phone.device) }
          }))
    }
    await desk.look().value
    phone.follow(desk, id: "old", token: "aa")
    phone.follow(desk, id: "other", token: "bb", run: "run_2")
    let register = try #require(phone.workspace.onActivityConnection)
    await register()
    #expect(sent == ["follow aa"])
    await desk.look().value
    #expect(sent == ["follow aa", "follow bb"])

    // Both old addresses must go before registering the replacement token.
    sent.removeAll()
    phone.shown = [.init(id: "old", run: "run_1", token: "cc")]
    let withdraw = try #require(phone.workspace.onActivityConnection)
    await withdraw()
    #expect(sent == ["unfollow aa"])
    await desk.look().value
    #expect(sent == ["unfollow aa", "unfollow bb", "follow cc"])
  }

  @Test func aQueuedRetryCannotOutliveItsWorkspaceOnTheSameDevice() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.refuses = true
    phone.follow(desk, id: "old", token: "aa")
    await desk.look().value
    let connected = try #require(phone.workspace.onActivityConnection)
    // Enqueue on the old workspace, then replace it before the main actor runs the work.
    let queued = Task.immediate { await connected() }
    phone.workspace = Link(phone.device)
    await queued.value
    #expect(phone.attempts == 1)
    phone.refuses = false
    await desk.look().value
    #expect(phone.messages == ["first follow run_1 aa"])
  }

  @Test func aPendingAddressGetsOneTryEachTimeTheSameDeviceGoesLive() async throws {
    defer { clean() }
    let phone = Phone()
    let kept = try defaults()
    let first = phone.desk(kept)
    phone.follow(first, id: "old", token: "aa")
    phone.live = false
    await first.look().value
    #expect(phone.messages.isEmpty)

    // After restart there is no new token, change of device or return to the foreground.
    let reopened = phone.desk(kept)
    await reopened.look().value
    #expect(reopened.followed == ["run_1"])
    let before = phone.attempts
    func changeLink(_ live: Bool) async {
      guard phone.live != live else { return }
      phone.live = live
      if live { await phone.workspace.onActivityConnection?() }
    }
    phone.refuses = true
    await changeLink(true)
    #expect(phone.attempts == before + 1)
    phone.refuses = false
    await changeLink(true)
    await changeLink(false)
    #expect(phone.attempts == before + 1)
    await changeLink(true)
    #expect(phone.messages == ["first follow run_1 aa"])
    await changeLink(false)
    await changeLink(true)
    #expect(phone.attempts == before + 2)
    #expect(reopened.followed == ["run_1"])
    #expect(phone.removals.isEmpty)
  }

  @Test func onlyTheCurrentWorkspaceRetriesEvenWhileVisitingACopy() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.refuses = true
    phone.follow(desk, id: "old", token: "aa")
    await desk.look().value
    let old = phone.workspace
    let before = desk.connection
    phone.workspace = Link(old.deviceId)
    #expect(desk.connection != before)
    await desk.look().value
    let attempts = phone.attempts
    phone.trying = true
    await old.onActivityConnection?()
    #expect(phone.attempts == attempts)
    let connected = try #require(phone.workspace.onActivityConnection)
    await connected()
    #expect(phone.attempts == attempts + 1)
    phone.refuses = false
    await connected()
    await connected()
    #expect(phone.attempts == attempts + 2)
    #expect(desk.followed == ["run_1"])
    #expect(phone.messages == ["first follow run_1 aa"])
    #expect(phone.removals.isEmpty)
  }

  @Test func staleActionsInACopyCannotChangeRealFollows() async throws {
    defer { clean() }
    let phone = Phone()
    let desk = phone.desk(try defaults())
    phone.follow(desk, id: "old", token: "aa")
    await desk.look().value
    let device = try #require(desk.connection?.device)
    phone.trying = true
    await desk.stop("run_1", on: device)
    desk.follow("run_2", on: device) {
      Issue.record("A tap in the copy reached the lock screen")
      return "copy"
    }
    #expect(desk.followed == ["run_1"])
    #expect(phone.removals.isEmpty)
    #expect(phone.messages == ["first follow run_1 aa"])

    // Apple's change still belongs to the real pairing, even while its window is away.
    phone.shown = [.init(id: "old", run: "run_1", token: "bb")]
    let token = try #require(phone.tokens["old"])
    await token()
    #expect(
      phone.messages == ["first follow run_1 aa", "first unfollow aa", "first follow run_1 bb"])
    phone.trying = false
    await desk.stop("run_1", on: device)
    #expect(phone.removals == [["old"]])
    #expect(phone.messages.last == "first unfollow bb")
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
        desk.connection?.device
      } onChange: {
        changed()
      }
      #expect(previous == "first")
      phone.device = "second"
      #expect(desk.connection?.device == "second")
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
