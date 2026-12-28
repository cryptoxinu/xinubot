import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// The app in a try-out: it sees the copy, and nothing that happens there reaches the bots or this device (R-569).
@MainActor @Suite(.closesFirst) struct TryOutTests {
  private let mac = FakeDaemon()
  private let copy = FakeDaemon()

  private func open(
    locks: LockRules = .phone, clock: any Clock<Duration> = QuickClock()
  ) async throws -> (Device, Workspace) {
    await mac.turn { $0.add(thread: plainThread()) }
    await copy.turn { $0.add(thread: plainThread("thr_copy")) }
    let device = try await Device(mac, id: "dev_1", clock: clock, locks: locks)
    let real = try await device.open()
    try await eventually("live") { real.link.isLive }
    return (device, real)
  }

  private func openTryOut(_ device: Device) async throws -> Workspace {
    await mac.tries(on: copy)
    try await device.client.openTryOut()
    let tryOut = try #require(device.client.tryOut)
    try await eventually("the try-out is live") { tryOut.link.isLive }
    return tryOut
  }

  private func threads(_ workspace: Workspace) async throws -> [ThreadId] {
    for await all in workspace.store.observeRoster() { return all.threads.map(\.thread.id) }
    return []
  }

  @Test func itShowsTheCopyAndTellsTheBotsNothing() async throws {
    let (device, real) = try await open()
    let tryOut = try await openTryOut(device)
    #expect(tryOut.isTryOut && !real.isTryOut)
    try await eventually("the talk of the copy") { try await threads(tryOut) == ["thr_copy"] }

    try await tryOut.outbox.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/thr_copy/messages",
        body: ["blocks": .array([.object(["type": .string("text"), "text": .string("Hi")])])],
        threadId: "thr_copy"))
    try await eventually("it is there") {
      await copy.seen.contains { $0.method == "POST" && $0.path == "/threads/thr_copy/messages" }
    }
    // Each request of it goes to the one Mac, under the one address for this.
    let id = try #require(device.client.tryOutStatus?.id)
    #expect(await mac.seen.contains { $0.path == "/try/on/\(id)/threads/thr_copy/messages" })
    #expect(await !mac.seen.contains { $0.method == "POST" && $0.path.hasPrefix("/threads") })
    #expect(try await threads(real) == [thread])
    #expect(try await real.store.outbox().isEmpty)
  }

  @Test func nobodySignsInIt() async throws {
    let (device, real) = try await open()
    let tryOut = try await openTryOut(device)
    #expect(real.canApprove)
    #expect(!tryOut.canApprove && tryOut.approving == .tryOut)
    await #expect(throws: WorkspaceError.onlyTryOut) {
      try await tryOut.submit(
        .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "Go on")
    }
    #expect(real.canApprove)
  }

  @Test func whatItTellsReachesNothingOfThisDevice() async throws {
    let (device, _) = try await open()
    // The bots' own link writes these down soon after it is there, and that has nothing to do with the try-out.
    try await eventually("what the app notes itself") {
      let own = try device.identities.identity()
      return own?.gaveSecret == true && own?.knownDevices != nil && own?.auditN != nil
    }
    let before = try #require(try device.identities.identity())
    let state = device.notifier.state.withLock { ($0.shown.count, $0.badge, $0.withdrawn.count) }
    let tryOut = try await openTryOut(device)
    let notice = Notice(id: "a", title: "From the try-out", body: "", category: "x")
    await tryOut.notices.show(notice)
    await tryOut.notices.setBadge(7)
    await tryOut.notices.withdraw(["b"])
    #expect(await tryOut.compose(ComposeRequest(participants: ["a"], text: "Hi")) == .failed)
    let after = device.notifier.state.withLock { ($0.shown.count, $0.badge, $0.withdrawn.count) }
    #expect(state == after)
    #expect(try device.identities.identity() == before)
    let asks = ["/devices", "/link", "/push", "/restore"]
    #expect(await copy.seen.allSatisfy { !asks.contains($0.path) })
  }

  /// The link stays the one of the app, so the bots go on when the try-out is closed.
  @Test func theWayBackLeadsToTheBotsAsTheyWere() async throws {
    // Nobody touches anything here, and after a while that would count as away.
    let (device, real) = try await open(clock: StoppedClock())
    let tryOut = try await openTryOut(device)
    #expect(!real.isAttended && tryOut.isAttended)
    await device.client.closeTryOut()
    #expect(device.client.tryOut == nil && device.client.tryOutEnd == nil)
    #expect(real.link.isLive && real.isAttended)
    // It can be opened again.
    try await device.client.openTryOut()
    #expect(device.client.tryOut != nil && device.client.tryOut !== tryOut)
  }

  @Test func anEndOnTheMacClosesItAndNothingElse() async throws {
    let (device, real) = try await open()
    _ = try await openTryOut(device)
    await mac.endTryOut()
    try await eventually("it closed") { device.client.tryOut == nil }
    #expect(device.client.tryOutEnd == .gone)
    #expect(try opened(device.client) === real)
    #expect(try device.identities.identity() != nil)
  }

  @Test func replacingACopyEndsAnIdleVisit() async throws {
    let (device, real) = try await open()
    _ = try await openTryOut(device)
    #expect(await copy.isWatched)
    await mac.tries(on: FakeDaemon())
    #expect(await copy.cuts == 1)
    try await eventually("it closed") { device.client.tryOut == nil }
    #expect(device.client.tryOutEnd == .gone)
    #expect(try opened(device.client) === real)
    #expect(real.link.isLive)
  }

  /// Another device has deleted it and made a new one at once, and this one has heard of neither.
  @Test func whatWasWrittenForOneCopyNeverGoesIntoTheNext() async throws {
    let (device, real) = try await open()
    let tryOut = try await openTryOut(device)
    let next = FakeDaemon()
    await next.turn { $0.add(thread: plainThread("thr_copy")) }
    let id = try #require(device.client.tryOutStatus?.id)
    // The stream's end cannot reach the phone. The first word of it is the answer to the message.
    await copy.loseStreams()
    await mac.tries(on: next)
    try await tryOut.outbox.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/thr_copy/messages",
        body: ["blocks": .array([.object(["type": .string("text"), "text": .string("Hi")])])],
        threadId: "thr_copy"))
    try await eventually("it closed") { device.client.tryOut == nil }
    #expect(device.client.tryOutEnd == .gone)
    #expect(
      await mac.seen.contains {
        $0.method == "POST" && $0.path == "/try/on/\(id)/threads/thr_copy/messages"
      })
    #expect(await next.seen.isEmpty)
    #expect(try await real.store.outbox().isEmpty)
    // The next visit is of the new one, and brings nothing along.
    try await device.client.openTryOut()
    let second = try #require(device.client.tryOut)
    #expect(second !== tryOut)
    try await eventually("live") { second.link.isLive }
    #expect(try await second.store.outbox().isEmpty)
    #expect(await !next.seen.contains { $0.method == "POST" })
  }

  @Test func oneThatIsGoneIsNotOpened() async throws {
    let (device, _) = try await open()
    try await device.client.openTryOut()
    #expect(device.client.tryOut == nil && device.client.tryOutEnd == .gone)
  }

  /// The copy does not know this device. That is no word about the pairing.
  @Test func aDeviceThatCameLaterStaysPaired() async throws {
    let (device, real) = try await open()
    await mac.tries(on: copy)
    await copy.forgets("dev_1")
    try await device.client.openTryOut()
    try await eventually("it closed") { device.client.tryOut == nil }
    #expect(device.client.tryOutEnd == .cameLater)
    #expect(try opened(device.client) === real)
    #expect(await !mac.seen.contains { $0.path.hasSuffix("/sync/ledger") })
  }

  @Test func restartingACopyKeepsTheDevicesItKnewWhenMade() async throws {
    let (_, real) = try await open()
    await mac.turn { [copy] in $0.copyToTry = copy }
    let make = Mutation(kind: .other, route: "POST /try", body: ["model": .bool(false)])
    try await real.now(make)
    var stopped = await mac.tryStatus
    let id = try #require(stopped.id)
    stopped.state = .stopped
    await mac.endTryOut(stopped)

    let later = try await Device(mac, id: "dev_2")
    let other = try await later.open()
    try await real.now(
      Mutation(
        kind: .other, route: "POST /try", body: ["model": .bool(false), "id": .string(id)]))
    let path = "/try/on/\(id)/snapshot"
    _ = try await real.read(path)
    do {
      _ = try await other.read(path)
      Issue.record("A device paired while the copy was stopped got into it")
    } catch DaemonError.refused(let body) {
      #expect(body.code == .conflict)
      #expect(body.details?["reason"] == .string("not_in_try"))
    }

    await mac.endTryOut()
    try await real.now(make)
    let next = try #require(await mac.tryStatus.id)
    #expect(next != id)
    _ = try await other.read("/try/on/\(next)/snapshot")
  }

  /// The band says which copy this is, and an end is told of that one alone.
  @Test func whatTheMacSaysOfTheCopyIsKept() async throws {
    let (device, _) = try await open()
    #expect(device.client.tryOutStatus == nil)
    await mac.tries(on: copy, model: true, version: "1.1.0")
    try await device.client.openTryOut()
    let first = try #require(device.client.tryOutStatus)
    #expect(first.version == "1.1.0" && first.model == true && first.id != nil)
    await mac.endTryOut()
    try await eventually("it closed") { device.client.tryOut == nil }
    #expect(device.client.tryOutStatus?.id == first.id)
    await mac.tries(on: copy)
    #expect(await mac.tryStatus.id != first.id)
  }

  @Test func aLockAndAWipeCloseItToo() async throws {
    let (device, _) = try await open()
    _ = try await openTryOut(device)
    await device.client.take(.locked)
    #expect(device.client.tryOut == nil)
    await device.client.unlock()
    let real = try opened(device.client)
    try await eventually("live again") { real.link.isLive }
    _ = try await openTryOut(device)
    await device.client.wipe()
    #expect(device.client.tryOut == nil)
    guard case .unpaired = device.client.phase else {
      Issue.record("not unpaired")
      return
    }
  }
}
