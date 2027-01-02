import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

@MainActor
private func newClient(
  _ daemon: FakeDaemon, vault: SoftwareVault = SoftwareVault(),
  identities: MemoryIdentityStore = MemoryIdentityStore(), session: TestSession = TestSession(),
  mirror: any MirrorVault = MemoryVault(), now: @escaping @Sendable () -> Date = { Date() }
) -> Client {
  Opened.note(
    Client(
      platform: Platform(
        keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(), session: session),
      identities: identities, transport: { _, _ in daemon.transport }, clock: QuickClock(), now: now
    ))
}

@MainActor @Suite(.closesFirst) struct PairingTests {
  let daemon = FakeDaemon()
  let vault = SoftwareVault()
  let identities = MemoryIdentityStore()

  private func pairing(_ reason: PairingReason = .first) async throws -> (Client, Pairing) {
    let client = newClient(daemon, vault: vault, identities: identities)
    await client.start()
    client.beginPairing(reason)
    return (client, try #require(client.pairing))
  }

  /// The pairing counts, and its first opening is too late.
  @Test func aPhoneThatIsLockedAtTheEndOfItsPairingStaysLocked() async throws {
    let mirror = BusyVault(folder: Opened.folder())
    let client = newClient(daemon, vault: vault, identities: identities, mirror: mirror)
    await client.start()
    client.beginPairing(.first)
    let pairing = try #require(client.pairing)
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    mirror.whileOpening.withLock { $0 = { await client.take(.locked) } }
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    #expect(client.isLocked)
    await client.unlock()
    try await opened(client).close()
  }

  @Test func noKeyCountsBeforeBothAnswers() async throws {
    await daemon.turn { $0.macSaysYes = nil }
    let (client, pairing) = try await pairing()
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    guard case .match(let digits) = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    #expect(digits.count == 6)
    let answer = Task { await pairing.answer(match: true) }
    try await eventually("it asks") {
      await daemon.seen.filter { $0.path == "/pair/status" }.count > 2
    }
    #expect(pairing.step == .waiting)
    #expect(try identities.identity() == nil)
    await daemon.turn { $0.macSaysYes = true }
    await answer.value
    #expect(pairing.step == .done)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    #expect(workspace.canApprove)
    try await eventually("live") { workspace.link.isLive }
  }

  @Test func aNoOnEitherSideRemovesTheKeys() async throws {
    let (first, here) = try await pairing()
    await here.scanned(daemon.qr, deviceName: "Test phone")
    await here.answer(match: false)
    #expect(here.step == .failed(.declined))
    #expect(vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
    await daemon.turn { $0.macSaysYes = false }
    let (second, there) = try await pairing()
    await there.scanned(daemon.qr, deviceName: "Test phone")
    await there.answer(match: true)
    #expect(there.step == .failed(.declined))
    #expect(vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
    withExtendedLifetime((first, second)) {}
  }

  @Test func aHostWithAnotherKeyNeverSeesTheCode() async throws {
    await daemon.turn { $0.impostor = true }
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    #expect(pairing.step == .failed(.wrongKey))
    #expect(await daemon.seen.isEmpty)
  }

  @Test func aLostWordAboutTheDigitsIsNoFailure() async throws {
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    await daemon.turn { $0.loseAnswers = 1 }
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
  }

  @Test func otherTextIsNoCode() async throws {
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned("https://example.com", deviceName: "Test phone")
    #expect(pairing.step == .failed(.notACode))
    pairing.again()
    #expect(pairing.step == .scan)
  }

  @Test func newKeysKeepTheOutbox() async throws {
    let folder = Opened.folder()
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let first = try await device.open()
    await first.pauseSync()
    // On its way when the link was cut, so nobody knows whether the Mac has it.
    let now = Date().millis
    try await first.store.enqueue(
      Mutation(kind: .message, route: "POST /threads/x/messages"), id: UUID(), at: now)
    _ = try await first.store.nextToSend(at: now)
    try await first.store.enqueue(
      Mutation(kind: .other, route: "POST /pause"), id: UUID(), at: now)
    try await first.store.enqueue(
      Mutation(kind: .decision, route: "POST /actions/x/decision"), id: UUID(), at: now)
    let old = try device.vault.signers(device.keys)
    device.vault.state.withLock { $0.changeFaces() }
    await daemon.turn {
      $0.refusals["/pause"] = ErrorBody(
        code: .conflict, message: "", retryable: false)
    }
    device.client.beginPairing(.newKeys)
    let pairing = try #require(device.client.pairing)
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    let second = try opened(device.client)
    #expect(second.canApprove && second.deviceId != "dev_1")
    let keys = try #require(try device.identities.identity()).keys
    #expect(keys.pairing == device.keys.pairing && keys != device.keys)
    let new = try device.vault.signers(keys)
    #expect(new.approval?.keyId != old.approval?.keyId && new.device.keyId != old.device.keyId)
    try await eventually("the old device is revoked") {
      await daemon.seen.contains { $0.path == "/devices/dev_1/revoke" }
    }
    try await eventually("the rest is as it was") {
      try await second.store.outbox().map(\.state) == [.held, .refused, .expired]
    }
  }
}

@MainActor @Suite(.closesFirst) struct LockTests {
  /// Without a network that lets Apple through, or before its first answer, nobody says where this phone is found.
  @Test func nothingWaitsForThePushService() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    device.notifier.state.withLock { ($0.permission, $0.isSilent) = (.allowed, true) }
    _ = try await device.open()
    let waiting = { device.notifier.state.withLock { $0.waiting } }
    try await eventually("it is asked") { waiting() == 1 }
    device.session.send(.inactive)
    device.session.send(.sleep)
    try await eventually("covered") { device.client.isCovered }
    device.session.send(.active)
    try await eventually("the owner sees the app") { !device.client.isCovered }
    #expect(waiting() == 1)
    device.session.send(.locked)
    try await eventually("locked") { device.client.isLocked }
    try await eventually("nobody waits any more") { waiting() == 0 }
  }

  /// Whoever puts the phone away while they speak in a call does not hang up. The app closes right after it, unless the
  /// owner has proved meanwhile that it is them.
  @Test(arguments: [true, false]) func aLockedPhoneStaysOnTheLine(comesBack: Bool) async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    let workspace = try await device.open()
    workspace.line(isOn: true)
    await device.client.take(.sleep)
    await device.client.take(.locked)
    #expect(!device.client.isLocked && device.client.isCovered)
    if comesBack {
      await device.client.take(.active)
      #expect(!device.client.isLocked && !device.client.isCovered)
      workspace.line(isOn: false)
      for _ in 0..<20 { try await Task.sleep(for: .milliseconds(5)) }
      #expect(!device.client.isLocked, "the owner is in front of it")
    } else {
      workspace.line(isOn: false)
      try await eventually("it closes now") { device.client.isLocked }
      await device.client.take(.active)
      try await eventually("open") { !device.client.isLocked }
    }
    // Nobody speaks any more, so the next lock closes at once.
    await device.client.take(.locked)
    #expect(device.client.isLocked)
  }

  /// A call goes on while the phone is locked. Whoever unlocks the phone then is not yet the owner for the app: it stays
  /// covered, and nothing comes from the Mac, until they have proved it.
  @Test(arguments: [[SessionEvent.sleep], [.sleep, .locked], [.locked]])
  func aCallOpensNothingToWhoeverUnlocksThePhone(away: [SessionEvent]) async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let (client, session) = (device.client, device.session)
    let workspace = try await device.open()
    try await eventually("it is linked") { workspace.link.isLive }
    workspace.line(isOn: true)
    session.set(opens: false)
    let before = session.questions.withLock { $0 }
    for event in away { await client.take(event) }
    #expect(client.isHeld && client.isCovered)
    // The sync itself has ended by now. `link` is what the screen was told of it, and that comes a moment later.
    #expect(await !workspace.engine.isLive, "the sync stands still")
    try await eventually("the screen hears of it") { !workspace.link.isLive }
    let greetings = await daemon.greetings

    await client.take(.active)
    #expect(session.questions.withLock { $0 } == before + 1, "it asks by itself, and once")
    #expect(client.isHeld && client.isCovered && client.asksOnCover)
    // Nothing that is done to a covered app opens it.
    for event in [SessionEvent.input, .seen, .inactive, .active, .wake] { await client.take(event) }
    await client.unlock()
    #expect(client.isHeld && client.isCovered && !workspace.link.isLive)
    #expect(await !workspace.engine.isLive)
    #expect(await daemon.greetings == greetings, "nobody has turned to the Mac meanwhile")
    #expect(workspace.isOnTheLine, "the call goes on all the same")

    session.set(opens: true)
    await client.unlock()
    #expect(!client.isHeld && !client.isCovered && !client.isLocked)
    try await eventually("it is linked again") { workspace.link.isLive }
    #expect(workspace.isOnTheLine)
    await client.take(.locked)
    workspace.line(isOn: false)
    try await eventually("closed") { client.isLocked }
  }

  /// The call ends while nobody has proved to be the owner. The app is then locked like any other.
  @Test func aHeldAppLocksWhenTheCallEnds() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    let workspace = try await device.open()
    workspace.line(isOn: true)
    device.session.set(opens: false)
    await device.client.take(.sleep)
    await device.client.take(.active)
    #expect(device.client.isHeld && !device.client.isLocked)
    workspace.line(isOn: false)
    try await eventually("locked") { device.client.isLocked }
    #expect(!device.client.isHeld)
    await device.client.unlock()
    #expect(device.client.isLocked, "and it still asks")
  }

  private final class SeenLinks { var all: [Bool] = [] }

  /// "Hang up" is all that the cover can do without a proof. It goes by itself: the sync stands still, what waits for the Mac
  /// waits on, and nothing is left open.
  @Test func theCoverHangsUpAndNothingElseGoes() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let seen = SeenLinks()
    let route = "/cards/card_1/answer"
    workspace.line(isOn: true) { [weak workspace] in
      try? await workspace?.alone(
        Mutation(
          kind: .cancel, route: "POST \(route)",
          body: ["answer": .object(["kind": .string("hang_up")])], cardId: "card_1"))
      seen.all.append(workspace?.link.isLive == true)
      workspace?.line(isOn: false)
    }
    await device.client.endHeldCall()
    #expect(seen.all.isEmpty, "an open app has its own button")
    device.session.set(opens: false)
    await device.client.take(.sleep)
    await device.client.take(.active)
    try await workspace.say("Not yet")
    let (before, greetings) = (await daemon.seen.count, await daemon.greetings)
    await device.client.endHeldCall()
    #expect(seen.all == [false], "nothing else has begun")
    #expect(await daemon.seen.dropFirst(before).map(\.path) == [route])
    #expect(await daemon.greetings == greetings + 1, "the Mac has proved itself first")
    try await eventually("locked") { device.client.isLocked }
    #expect(await daemon.seen.allSatisfy { !$0.path.hasSuffix("/messages") })
    // What was written goes once the owner has opened the app.
    device.session.set(opens: true)
    await device.client.unlock()
    let reopened = try opened(device.client)
    try await eventually("it arrives") { try await reopened.texts(of: .owner) == ["Not yet"] }
    await reopened.close()
  }

  /// A Mac that was unlocked is taken for its owner, as everywhere. It waits for their first touch.
  @Test func aMacInACallOpensAtTheFirstTouch() async throws {
    let device = try await Device(
      FakeDaemon(), id: "dev_1", clock: StoppedClock(), locks: .mac)
    let workspace = try await device.open()
    try await eventually("it is linked") { workspace.link.isLive }
    workspace.line(isOn: true)
    await device.client.take(.locked)
    await device.client.take(.wake)
    #expect(device.client.isHeld && device.client.isCovered)
    #expect(await !workspace.engine.isLive, "the sync stands still")
    await device.client.take(.input)
    #expect(!device.client.isHeld && !device.client.isCovered && !device.client.isLocked)
    workspace.line(isOn: false)
    await device.client.take(.locked)
  }

  /// The way to the Mac comes back just as the app is locked, and the closed one hears of it.
  @Test func aClosedOneAsksForNoPush() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    device.notifier.state.withLock { ($0.permission, $0.isSilent) = (.allowed, true) }
    let workspace = try await device.open()
    let waiting = { device.notifier.state.withLock { $0.waiting } }
    try await eventually("it is asked") { waiting() == 1 }
    await workspace.close()
    try await eventually("nobody waits any more") { waiting() == 0 }
    workspace.registerForPush()
    for _ in 0..<40 where waiting() == 0 { try await Task.sleep(for: .milliseconds(5)) }
    #expect(waiting() == 0)
  }

  /// A Mac stands open on a desk. Without a touch the app closes there by itself, and with it the store and its key.
  @Test func aMacThatNobodyTouchesCloses() async throws {
    let clock = HoldingClock()
    clock.holdsNext(.seconds(5 * 60))
    let device = try await Device(FakeDaemon(), id: "dev_1", clock: clock, locks: .mac)
    let workspace = try await device.open()
    try await eventually("the time runs") { clock.isHolding }
    #expect(!device.client.isLocked)
    clock.letGo()
    try await eventually("locked") { device.client.isLocked }
    try await eventually("the store is closed") {
      (try? await workspace.store.link()) == nil
    }
    // It asks when the owner comes, and not before.
    #expect(!device.client.isCovered)
    clock.holdsNext(.seconds(5 * 60))
    await device.client.take(.active)
    #expect(!device.client.isLocked)
    await device.client.take(.locked)
  }

  /// There is one such time at once, however often the owner types, and none on an iPhone or behind the lock.
  @Test(arguments: [true, false]) func eachTouchBeginsTheTimeAnew(isMac: Bool) async throws {
    let clock = StoppedClock()
    let device = try await Device(
      FakeDaemon(), id: "dev_1", clock: clock, locks: isMac ? .mac : .phone)
    await device.client.start()
    _ = try opened(device.client)
    let limits = { clock.timers.count { $0 == .seconds(5 * 60) } }
    for _ in 0..<5 { await device.client.take(.input) }
    try await eventually("one waits") { limits() == (isMac ? 1 : 0) }
    #expect(!device.client.isLocked)
    await device.client.take(.locked)
    try await eventually("none waits") { limits() == 0 }
  }

  /// An iPhone that goes behind another app asks again after some minutes. A Mac that sleeps has closed already.
  @Test(arguments: [true, false]) func aMacClosesBeforeItSleeps(isMac: Bool) async throws {
    let device = try await Device(
      FakeDaemon(), id: "dev_1", clock: StoppedClock(), locks: isMac ? .mac : .phone)
    await device.client.start()
    await device.client.take(.sleep)
    #expect(device.client.isLocked == isMac && device.client.isCovered)
    await device.client.take(.wake)
    #expect(device.client.isLocked == isMac)
    await device.client.take(.locked)
  }

  /// On an unlocked Mac the first touch opens the app again, with what was half written. An iPhone asks each time.
  @Test(arguments: [true, false]) func comingBackToAMacAsksForNothing(isMac: Bool) async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(
      daemon, id: "dev_1",
      mirror: FolderVault(folder: folder, key: isMac ? Data(repeating: 7, count: 32) : nil),
      locks: isMac ? LockRules(idle: nil, onSleep: true, trustsDevice: true) : .phone)
    device.session.set(opens: false)
    await device.client.start()
    await device.client.take(.input)
    #expect(device.client.isLocked, "no touch opens it before the owner was asked once")
    device.session.set(opens: true)
    await device.client.unlock()
    let asked = device.session.questions.withLock { $0 }
    let first = try opened(device.client)
    try await eventually("the talk is there") { try await first.store.thread(thread).thread != nil }
    await first.ownerState.type(unsent("Half a tho"), in: thread)
    for back in [[SessionEvent.unlocked, .input], [.unlocked, .active]] {
      await device.client.take(.locked)
      #expect(device.client.isLocked)
      for event in back { await device.client.take(event) }
      if !isMac, device.client.isLocked { await device.client.take(.active) }
      let store = try opened(device.client).store
      #expect(try await store.composer(thread).text.text == "Half a tho")
    }
    #expect(device.session.questions.withLock { $0 } == (isMac ? asked : asked + 2))
    await device.client.take(.locked)
  }

  /// A bot that answers, a live picture and a talk by voice need no hands. The time stands still for as long as one of
  /// them can be seen, and begins anew after it. The lock of the Mac itself closes the app all the same.
  @Test func aMacStaysOpenUnderTheEyesOfTheOwner() async throws {
    let clock = StoppedClock()
    let device = try await Device(FakeDaemon(), id: "dev_1", clock: clock, locks: .mac)
    await device.client.start()
    let workspace = try opened(device.client)
    let limits = { clock.timers.count { $0 == .seconds(5 * 60) } }
    let (answer, picture) = (UUID(), UUID())
    try await eventually("the time runs") { limits() == 1 }
    workspace.keepOpen(answer, while: true)
    workspace.keepOpen(picture, while: true)
    workspace.keepOpen(answer, while: false)
    await device.client.take(.input)
    try await eventually("it stands still") { limits() == 0 }
    await device.client.take(.hidden)
    try await eventually("nobody can see it") { limits() == 1 }
    await device.client.take(.seen)
    try await eventually("the owner looks again") { limits() == 0 }
    workspace.keepOpen(picture, while: false)
    try await eventually("it is over") { limits() == 1 }
    workspace.keepOpen(picture, while: true)
    await device.client.take(.locked)
    #expect(device.client.isLocked)
  }

  @Test func lockedBackgroundPurgeIsStillKnownAtUnlock() async throws {
    let daemon = FakeDaemon()
    let mirror = FolderVault(folder: Opened.folder(), key: Data(repeating: 7, count: 32))
    let device = try await Device(
      daemon, id: "dev_1", mirror: mirror,
      locks: LockRules(idle: nil, onSleep: true, trustsDevice: true))
    let first = try await device.open()
    let before = try await first.store.link().purgeGeneration
    await device.client.take(.locked)
    try await eventually("closed") { (try? await first.store.link()) == nil }
    await daemon.append(
      .purgeApplied(PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: ["rec_1"], seqs: [])), in: nil)
    let during = try await device.client.borrow { background, _ in
      #expect(background !== first)
      try await eventually("background purge") { background.news.library.purges > 0 }
      return try await background.store.link().purgeGeneration
    }
    #expect(device.client.isLocked)
    #expect(during == before + 1)
    await device.client.take(.unlocked)
    await device.client.take(.input)
    let second = try opened(device.client)
    #expect(second !== first)
    #expect(try await second.store.link().purgeGeneration == during)
    #expect(second.news.library.purges == 0)
    await device.client.take(.locked)
  }

  /// What the owner sent without a way to the daemon arrives once, also where the store is in memory only.
  @Test(arguments: [true, false]) func theLockLosesNothingThatWasSent(isOnDisk: Bool) async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let mirror: any MirrorVault =
      isOnDisk ? FolderVault(folder: folder, key: Data(repeating: 7, count: 32)) : MemoryVault()
    let device = try await Device(
      daemon, id: "dev_1", mirror: mirror,
      locks: LockRules(idle: nil, onSleep: true, trustsDevice: true))
    let first = try await device.open()
    try await eventually("the talk is there") { try await first.store.thread(thread).thread != nil }
    await daemon.turn { $0.unreachable = .hostSilent }
    try await first.say("Hi")
    await first.ownerState.type(unsent("And th"), in: thread)
    await device.client.take(.locked)
    #expect(device.client.isLocked)
    await daemon.turn { $0.unreachable = nil }
    await device.client.take(.unlocked)
    await device.client.take(.input)
    let second = try opened(device.client)
    #expect((second === first) == !isOnDisk)
    try await eventually("it arrives") { try await second.texts(of: .owner) == ["Hi"] }
    #expect(try await second.store.composer(thread).text.text == "And th")
    let sent = await daemon.seen.filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }
    #expect(sent.count == 1)
    // Where nothing waits any more, nothing stays in memory either.
    try await eventually("all is there") { await !second.hasUnsent }
    await device.client.take(.locked)
    try await eventually("closed") { (try? await second.store.link()) == nil }
  }

  /// Words that the owner has begun on a card are no less theirs, also where the store is in memory only.
  @Test(arguments: [true, false]) func theLockKeepsWhatIsBegunOnACard(isOnDisk: Bool) async throws {
    let folder = Opened.folder()
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.add(
      card: CardRecord(
        id: "crd_1", threadId: thread, state: .open, createdBy: .bot,
        body: .question(QuestionCard(prompt: "When?", allowFreeText: true))))
    let mirror: any MirrorVault =
      isOnDisk ? FolderVault(folder: folder, key: Data(repeating: 7, count: 32)) : MemoryVault()
    let device = try await Device(
      daemon, id: "dev_1", mirror: mirror,
      locks: LockRules(idle: nil, onSleep: true, trustsDevice: true))
    let first = try await device.open()
    try await eventually("the card is there") { try await first.store.card("crd_1") != nil }
    try await first.store.keep(halfWritten: ["text": .string("At ni")], on: "crd_1")
    await device.client.take(.locked)
    #expect(device.client.isLocked)
    await device.client.take(.unlocked)
    await device.client.take(.input)
    let second = try opened(device.client)
    #expect((second === first) == !isOnDisk)
    #expect(try await second.store.halfWritten(on: "crd_1") == ["text": .string("At ni")])
    try await eventually("live") { second.link.isLive }
    try await second.now(
      Mutation(
        kind: .other, route: "POST /cards/crd_1/answer",
        body: ["answer": .object(["text": .string("At nine")])]))
    try await eventually("answered") { await !second.hasUnsent }
    await device.client.take(.locked)
    try await eventually("closed") { (try? await second.store.link()) == nil }
  }

  /// What goes on behind the lock of a Mac is there once. Work for a moment is done in it, and in none beside it.
  @Test func aWakeBehindTheLockUsesWhatIsThere() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(
      daemon, id: "dev_1", mirror: MemoryVault(),
      locks: LockRules(idle: nil, onSleep: true, trustsDevice: true))
    let first = try await device.open()
    try await eventually("the talk is there") { try await first.store.thread(thread).thread != nil }
    var woken: [Workspace] = []
    #expect(await device.client.wake { woken.append($0) } == false, "in front it needs none")
    #expect(woken.isEmpty)
    // Keep the message pending through the lock without making wake race a new connection.
    await daemon.turn { $0.holds = "/threads/\(thread)/messages" }
    try await first.say("Hi")
    await device.client.take(.locked)
    #expect(device.client.isLocked)
    let handled = await device.client.wake { workspace in
      #expect(device.client.isLocked)
      woken.append(workspace)
    }
    await daemon.letGo()
    #expect(handled)
    #expect(woken.count == 1 && woken.first === first)
    #expect(device.client.isLocked)
  }

  /// A large file that is on its way when the time is over gets as much time again, and no more than that.
  /// The message itself does not leave before the file is there.
  @Test(arguments: ["/blobs", "/threads"]) func theTimeWaitsOnceForWhatIsOnItsWay(
    held: String
  ) async throws {
    let clock = HoldingClock()
    clock.holdsNext(.seconds(5 * 60))
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", clock: clock, locks: .mac)
    let workspace = try await device.open()
    try await eventually("the talk is there") {
      try await workspace.store.thread(thread).thread != nil
    }
    try await eventually("the time runs") { clock.isHolding }
    await daemon.turn { $0.holds = held }
    let file = try await workspace.attach(
      Data("notes".utf8), name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("on its way") { workspace.isSending }
    clock.holdsNext(.seconds(5 * 60))
    clock.letGo()
    try await eventually("once more") { clock.isHolding }
    #expect(!device.client.isLocked)
    clock.letGo()
    try await eventually("locked") { device.client.isLocked }
    await daemon.letGo()
  }

  @Test func aFewMinutesAwayAskForFaceID() async throws {
    let time = Mutex(Date(millis: 1_800_000_000_000))
    let clock: @Sendable () -> Date = { time.withLock { $0 } }
    let daemon = FakeDaemon(now: clock)
    let vault = SoftwareVault()
    let keys = KeyRef(with: daemon.publicKey)
    await daemon.enrol("dev_1", signPub: vault.makeDeviceKey(keys).publicKey)
    _ = try vault.makeApprovalKey(keys)
    let session = TestSession()
    let client = newClient(
      daemon, vault: vault,
      identities: MemoryIdentityStore(
        Identity(
          place: .name("h"), daemonPub: daemon.publicKey, deviceId: "dev_1", epoch: 1, keys: keys)),
      session: session, now: clock)
    session.set(opens: false)
    await client.start()
    #expect(client.isLocked)
    session.set(opens: true)
    // The prompt itself takes the app out of front. Closing it must not bring the next one.
    await client.take(.inactive)
    await client.take(.active)
    #expect(client.isLocked)
    await client.take(.sleep)
    await client.take(.active)
    #expect(!client.isLocked)
    await client.take(.inactive)
    #expect(client.isCovered)
    await client.take(.sleep)
    time.withLock { $0 += 60 }
    session.set(opens: false)
    await client.take(.active)
    #expect(!client.isLocked && !client.isCovered)
    await client.take(.sleep)
    time.withLock { $0 += 301 }
    await client.take(.active)
    #expect(client.isLocked)
    session.set(opens: true)
    await client.unlock()
    await client.take(.locked)
    #expect(client.isLocked)
  }
}

@MainActor @Suite(.closesFirst) struct Approvals {
  let daemon = FakeDaemon()

  /// With a run it offers "for this task" and "always" too.
  private func card(expiresIn seconds: Int = 600, run: RunId? = nil) throws -> CardRecord {
    let content = ActionContent(
      tool: "mail", operation: "send", bot: "sage", space: "personal", machine: "host", binding: 1,
      target: ["account": .string("acc_1")], payloadSha256: sha256Hex("Hi"))
    return CardRecord(
      id: "crd_1", threadId: thread, runId: run, state: .open, createdBy: .engine,
      body: .approval(
        ApprovalCard(
          actionId: "act_1", summary: "", target: content.target, machine: "host", payload: "Hi",
          digestInput: try canonicalJson(content), expiresAt: Date().millis + seconds * 1000,
          epoch: 1, policyVersion: 1, rule: "", floor: false, earlier: [],
          choices: run == nil ? [.once, .never, .deny] : [.once, .task, .always, .never, .deny],
          grant: run == nil ? nil : grant(content), covers: run == nil ? [] : [.tainted],
          selection: run == nil ? nil : sheet(grant(content)))))
  }

  /// What "always" signs: the everyday sheet with the one term that answers the question.
  private func sheet(_ term: GrantBody) -> MandateOffer {
    var term = term
    term.mandateId = "man_1"
    return MandateOffer(
      pendingId: "prp_1", why: .fromNowOn, baseRevision: 0,
      sheet: MandateBody(
        expiresAt: Date().millis + 600_000, epoch: 1, deviceId: "", nonce: "", pendingId: "prp_1",
        mandateId: "man_1", version: 1, baseRevision: 0, bot: "sage", space: "personal",
        everyday: true, purpose: "What Sage may do", purposeBy: .owner, grants: [""],
        reach: MandateReach(uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0),
        balance: MandateBalance(modelDayMicro: 1, modelMonthMicro: 2), report: .brief, awayDays: 3,
        notAfter: term.notAfter),
      terms: [MandateTerm(grant: term, switches: [.tainted])], changes: [], bounds: [])
  }

  private func grant(_ content: ActionContent) -> GrantBody {
    GrantBody(
      grantId: "grt_1", tool: content.tool, operation: content.operation,
      subject: .contact(ContactSubject(account: "acc_1", handle: "ana@example.com")),
      binding: content.binding, bot: content.bot, space: content.space, coversTainted: false,
      coversDisclosure: false, scope: .standing, issuedAt: 0,
      notAfter: Date().millis + 86_400_000, epoch: 1, deviceId: "", nonce: "")
  }

  /// The daemon takes the permission only in the form it was minted for this decision.
  @Test(arguments: [ApprovalDecision.task, .always])
  func aPermissionIsTakenAsItWasOffered(_ decision: ApprovalDecision) async throws {
    await daemon.add(thread: plainThread())
    await daemon.run("run_1", .running, in: thread)
    let card = try card(run: "run_1")
    await daemon.add(card: card)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await workspace.decide(
      verify(card), decision, covering: [.tainted], reason: "Send", thread: thread, card: card.id)
    try await eventually("answered") {
      try await workspace.store.outbox().allSatisfy { $0.state != .queued && $0.state != .sending }
    }
    #expect(try await workspace.store.outbox().compactMap(\.lastError) == [])
    try await eventually("decided") {
      try await workspace.store.card("crd_1")?.state == .resolved
    }
    #expect(
      try await workspace.store.thread(thread).actions["act_1"] == .confirmed)
  }

  /// A task that is over can be given nothing more.
  @Test func aPermissionForATaskEndsWithIt() async throws {
    await daemon.add(thread: plainThread())
    await daemon.run("run_1", .succeeded, in: thread)
    let card = try card(run: "run_1")
    await daemon.add(card: card)
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await workspace.decide(
      verify(card), .task, reason: "Send", thread: thread, card: card.id)
    try await eventually("refused") {
      try await workspace.store.outbox().first?.lastError == .conflict
    }
    #expect(try await workspace.store.card("crd_1")?.state == .open)
  }

  /// A plain fact is kept with a tap. A rule asks for the face, and what replaces another fact asks twice.
  @Test func aProposalAsksForNoMoreThanItNeeds() async throws {
    await daemon.add(thread: plainThread())
    for (id, contradicts) in [("fact", nil), ("rule", nil), ("other", "fct_1")] {
      let body = ProposalCard(
        proposalId: "prp_\(id)", diff: id, contradicts: contradicts)
      await daemon.add(
        card: CardRecord(
          id: "crd_\(id)", threadId: thread, state: .open, createdBy: .engine,
          body: .proposal(body)))
    }
    await daemon.turn { $0.signedProposals = ["prp_rule"] }
    let workspace = try await Device(daemon, id: "dev_1").open()
    func keep(_ id: String, _ more: JSONObject = [:]) async -> ErrorCode? {
      let body = more.merging(["decision": .string("accept")]) { $1 }
      do {
        _ = try await workspace.now(
          Mutation(kind: .other, route: "POST /proposals/prp_\(id)/resolve", body: body))
        return nil
      } catch { return (error as? DaemonError)?.body?.code }
    }
    #expect(await keep("fact") == nil)
    #expect(await keep("rule") == .needsApproval)
    #expect(await keep("other") == .conflict)
    #expect(await keep("other", ["confirmReplace": .bool(true)]) == nil)
    let open = await daemon.cards.filter { $0.state == .open }.map(\.id)
    #expect(open == ["crd_rule"])
    await workspace.close()
  }

  /// What a screen reads comes over the signed link and is nowhere on the device afterwards.
  @Test func whatAScreenReadsIsNotKept() async throws {
    let path = "/memory/search?places=1&refs=drf_1,msg_1"
    await daemon.keep(Data("the blue door".utf8), for: path)
    let device = try await Device(daemon, id: "dev_1").open()
    #expect(try await device.read(path) == Data("the blue door".utf8))
    await #expect(throws: DaemonError.self) { try await device.read("/memory/search?refs=x") }
    await device.close()
    await #expect(throws: (any Error).self) { try await device.read(path) }
  }

  /// A large file is on its way. No, Stop and what is left to say do not wait for it.
  @Test func denyWaitsForNoFile() async throws {
    await daemon.add(thread: plainThread())
    let card = try card()
    await daemon.add(card: card)
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn { $0.holds = "/blobs" }
    let file = try await workspace.attach(
      Data("notes".utf8), name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("the file is on its way") {
      await daemon.seen.contains { $0.path == "/blobs" }
    }
    try await workspace.deny("act_1", expiresAt: nil, thread: thread, card: card.id)
    try await eventually("denied") { try await workspace.store.card("crd_1")?.state == .resolved }
    #expect(await daemon.messages.isEmpty)
    await daemon.letGo()
    try await eventually("sent") { await daemon.messages.count == 1 }
  }

  @Test func anApprovalSurvivesACutAndCountsOnce() async throws {
    await daemon.add(thread: plainThread())
    let card = try card()
    await daemon.add(card: card)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.loseAnswers = 1 }
    try await workspace.decide(verify(card), .once, reason: "Send", thread: thread, card: card.id)
    try await eventually("decided") {
      try await workspace.store.card("crd_1")?.state == .resolved
    }
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    let decided = await daemon.log.filter {
      if case .approvalResolved = $0.payload { true } else { false }
    }
    #expect(decided.count == 1)
    #expect(device.vault.state.withLock { $0.prompts.count } == 1)
  }

  /// Another device answered while the face was asked. The signature goes nowhere.
  @Test func whatIsAskedNoLongerIsNotSent() async throws {
    let card = try card()
    let workspace = try await Device(daemon, id: "dev_1").open()
    await #expect(throws: WorkspaceError.askedNoLonger) {
      try await workspace.decide(
        verify(card), .once, reason: "Send", thread: nil, card: card.id, ifStill: { false })
    }
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await !daemon.seen.contains { $0.path.hasSuffix("/decision") })
    await workspace.close()
  }

  @Test func aClosedFaceIDChangesNothing() async throws {
    let card = try card()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await #expect(throws: WorkspaceError.notSigned) {
      try await workspace.decide(verify(card), .once, reason: "", thread: nil, card: nil)
    }
    #expect(try await workspace.store.outbox().isEmpty)
  }

  @Test func withoutTheKeyTheOwnerCanStillDeny() async throws {
    await daemon.add(thread: plainThread())
    let card = try card()
    await daemon.add(card: card)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    device.vault.state.withLock { $0.changeFaces() }
    await #expect(throws: WorkspaceError.cannotApprove) {
      try await workspace.decide(verify(card), .once, reason: "", thread: nil, card: nil)
    }
    #expect(!workspace.canApprove)
    try await workspace.deny("act_1", expiresAt: nil, thread: thread, card: card.id)
    try await eventually("denied") { try await workspace.store.card("crd_1")?.state == .resolved }
    #expect(device.vault.state.withLock { $0.prompts }.isEmpty)
  }

  @Test func aDraftIsFrozenCheckedAndShown() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let target = SendTarget.mail(
      MailTarget(
        account: "acc_1", to: ["ana@example.com"], cc: [], bcc: [], subject: "Dinner",
        attachments: []))
    let same = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    #expect(same.differences.isEmpty)
    await daemon.turn {
      $0.alterPrepared = { $0.target["to"] = .array([.string("eve@example.com")]) }
    }
    let other = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    #expect(other.differences == [.recipients])
    await daemon.turn { $0.alterPrepared = { $0.payloadSha256 = sha256Hex("Bye") } }
    await #expect(throws: VerifyError.payloadMismatch) {
      _ = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    }
  }

  /// The stand-in checks the signature as the daemon does: every post, in its order, once.
  @Test func aSeriesGoesWithOneDecision() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let target = SendTarget.x(XTarget(account: "acc_1", attachments: []))
    let (approval, differences) = try await workspace.prepare(
      draft: "drf_1", rev: 2, text: "One\n---\nTwo", target: target)
    #expect(differences.isEmpty && approval.series?.parts.map(\.text) == ["One", "Two"])
    try await workspace.decide(approval, .once, reason: "Post", thread: nil, card: nil)
    try await eventually("it was taken") {
      try await workspace.store.outbox().isEmpty
    }
    let sent = await daemon.seen.filter { $0.path.hasSuffix("/decision") }.map(\.path)
    #expect(sent == ["/actions/\(approval.actionId)/decision"])
    #expect(device.vault.state.withLock { $0.prompts } == ["Post"])
    let one = try await workspace.prepare(draft: "drf_1", rev: 2, text: "One", target: target)
    #expect(one.approval.series == nil)
  }

  @Test func filesGoBeforeTheMessageAndHaveALimit() async throws {
    await daemon.add(thread: plainThread())
    let folder = Opened.folder()
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    await #expect(throws: WorkspaceError.tooLarge) {
      _ = try await workspace.attach(
        Data(count: Workspace.largestFile + 1), name: "a", mediaType: "text/plain")
    }
    let file = try await workspace.attach(
      Data("notes".utf8), name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("sent") { await daemon.messages.count == 1 }
    let paths = await daemon.seen.filter { $0.method == "POST" }.map(\.path)
      .filter { $0 != "/devices/continuity" }
    #expect(paths == ["/blobs", "/threads/\(thread)/messages"])
  }
}

@MainActor @Suite struct PresenceTests {
  /// Nobody touched it for a while, so another device may be told what happens.
  @Test func withoutATouchTheOwnerIsAway() async throws {
    let daemon = FakeDaemon()
    let clock = HoldingClock()
    let device = try await Device(daemon, id: "dev_1", clock: clock)
    let workspace = try await device.open()
    try await eventually("away") { await daemon.presence.last?.presence == .idle }
    #expect(await daemon.presence.allSatisfy { $0.kit == 1 })
    // The next time without a touch is over when the daemon has heard of this one, and not before.
    clock.holdsNext(Workspace.idleAfter)
    await device.client.take(.input)
    try await eventually("there") { await daemon.presence.last?.presence == .active }
    try await eventually("the time runs") { clock.isHolding }
    clock.letGo()
    try await eventually("away again") { await daemon.presence.last?.presence == .idle }
    // A new connection says once more what holds.
    let changes = await daemon.presence.map(\.presence).reduce(into: [StreamPresence.Presence]()) {
      if $0.last != $1 { $0.append($1) }
    }
    #expect(changes.suffix(3) == [.idle, .active, .idle])
    await workspace.close()
  }

  /// On a Mac the window stays in view behind another app. The owner is away all the same, and nothing is covered.
  @Test func behindAnotherAppTheOwnerIsAway() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1", clock: ContinuousClock())
    let workspace = try await device.open()
    try await eventually("there") { await daemon.presence.last?.presence == .active }
    await device.client.take(.behind)
    try await eventually("away") { await daemon.presence.last?.presence == .idle }
    #expect(!device.client.isCovered && !device.client.isLocked)
    await workspace.close()
  }

  /// A Mac that wakes shows no question over another app. It asks when the owner comes to this one.
  @Test func aMacThatWakesAsksNobody() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    _ = try await device.open()
    await device.client.take(.sleep)
    await device.client.take(.locked)
    await device.client.take(.unlocked)
    await device.client.take(.wake)
    #expect(device.client.isLocked && !device.client.isCovered)
    await device.client.take(.active)
    #expect(!device.client.isLocked)
    await device.client.take(.locked)
  }

  /// When the app on the Mac ends, nothing is left that could take its notices back.
  @Test func anAppThatEndsTakesItsNoticesAlong() async throws {
    let device = try await Device(FakeDaemon(), id: "dev_1")
    _ = try await device.open()
    device.notifier.show(Notice(id: "crd_1", title: "", body: ""))
    device.notifier.setBadge(3)
    await device.client.quit()
    #expect(device.client.isLocked)
    #expect(device.notifier.delivered().isEmpty && device.notifier.pending().isEmpty)
    #expect(device.notifier.state.withLock { $0.badge } == 0)
  }

  @Test func aClosedWorkspaceLetsGoOfEverything() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    weak var engine: SyncEngine?
    weak var before: Workspace?
    do {
      let workspace = try await device.open()
      (engine, before) = (workspace.engine, workspace)
      await workspace.ownerState.put(.roster, .object([:]))
    }
    #expect(engine != nil)
    await device.client.take(.locked)
    try await eventually("gone") { engine == nil && before == nil }
  }
}

extension Client {
  var isLocked: Bool { if case .locked = phase { true } else { false } }
}
