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

private let on = KnownLock(isOn: true, idleMinutes: 240, hasPin: false, pinRests: false)
private let route = "/threads/\(thread)/messages"

/// The lock of the app (R-703, R-708): when it asks, when it does not, and that nothing the owner said is ever lost to it.
@MainActor @Suite(.closesFirst) struct OwnerLockTests {
  private let slept: Slept
  private let daemon: FakeDaemon
  private let folder = Opened.folder()

  init() {
    let slept = Slept()
    self.slept = slept
    daemon = FakeDaemon(now: { slept.date })
  }

  /// Keep the app open while the suite runs. QuickClock would end attention in 60 ms.
  /// `known`: what the phone has heard of the lock before it starts.
  private func phone(
    _ known: KnownLock? = on, locks: LockRules = .phone, mirror: (any MirrorVault)? = nil,
    clock: any Clock<Duration> = ContinuousClock(),
    set: @Sendable (inout FakeLock) -> Void = { _ in }
  ) async throws -> Device {
    var lock = FakeLock()
    lock.idleMinutes = 240
    set(&lock)
    await daemon.turn { [lock] in $0.lock = lock }
    if await daemon.threads.isEmpty { await daemon.add(thread: plainThread()) }
    let device = try await Device(
      daemon, id: "dev_1", mirror: mirror ?? FolderVault(folder: folder), clock: clock,
      locks: locks,
      now: { [slept] in slept.date }, setsUpVault: false)
    note(known, device)
    return device
  }

  private func note(_ known: KnownLock?, _ device: Device) {
    guard var identity = device.identities.load()?.identity else { return }
    identity.lock = known
    device.identities.save(.paired(identity))
  }

  private func faces(_ device: Device) -> [String] { device.vault.state.withLock { $0.prompts } }
  private var proofs: [String] { get async { await daemon.lock?.proofs.values.sorted() ?? [] } }

  private func order(_ words: String, _ workspace: Workspace) async throws {
    try await workspace.ready(for: [.text(TextBlock(text: words, inputKind: .typed))])
    try await workspace.say(words)
  }

  private func arrives(_ words: [String], _ workspace: Workspace) async throws {
    try await eventually("\(words) arrive") {
      let isEmpty = try await workspace.store.outbox().isEmpty
      return try await workspace.texts() == words && isEmpty
    }
  }

  /// Only after the Mac has the opening of the start, so that a test sees its own alone.
  private func cutOff(_ workspace: Workspace) async throws {
    try await eventually("opened") {
      guard await daemon.lock?.openings == 1 else { return false }
      return try await workspace.store.outbox().isEmpty
    }
    await daemon.turn {
      $0.unreachable = .unreachable
      $0.cut()
    }
    try await eventually("no line") { !workspace.link.isLive }
  }

  // MARK: Locked once more

  /// The phone is locked again while it asks for the face. Whoever takes it up after that is somebody else, perhaps, and
  /// finds no session of the one before.
  @Test(arguments: [SessionEvent.sleep, .locked], [true, false])
  func aFaceFromBeforeTheLastLockOpensNothing(again: SessionEvent, inACall: Bool) async throws {
    let device = try await phone()
    let client = device.client
    let workspace = try await device.open()
    workspace.line(isOn: inACall)
    await client.take(.locked)
    let isShut = { !client.lock.isOpen && (inACall ? client.isHeld : client.isLocked) }
    #expect(isShut() && faces(device).count == 1)

    device.vault.state.withLock { $0.whileAsked = { await client.take(again) } }
    await client.take(.active)
    #expect(faces(device).count == 2)
    #expect(isShut(), "that look was for the time before")
    #expect(device.vault.state.withLock { $0.endedLooks.count } >= 2, "and it signs nothing more")

    // The next one is asked, and is not the owner.
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await client.unlock()
    #expect(faces(device).count == 3)
    #expect(isShut())

    await client.unlock()
    #expect(faces(device).count == 4)
    #expect(client.lock.isOpen && !client.isHeld && !client.isLocked)
    let reopened = try opened(client)
    reopened.line(isOn: false)
    await reopened.close()
  }

  /// The look was good, and the phone is locked while its store is still being opened.
  @Test(arguments: [SessionEvent.sleep, .locked])
  func aLockWhileTheAppOpensLeavesItClosed(again: SessionEvent) async throws {
    let vault = BusyVault(folder: folder)
    let device = try await phone(mirror: vault)
    let client = device.client
    _ = try await device.open()
    await client.take(.locked)
    #expect(client.isLocked)

    let locked = vault.locked
    vault.whileOpening.withLock { $0 = { await client.take(again) } }
    await client.unlock()
    #expect(faces(device).count == 2)
    #expect(client.isLocked && !client.lock.isOpen, "nothing is shown that opened too late")
    #expect(vault.locked == locked + 1, "and it is closed again")

    await client.unlock()
    #expect(faces(device).count == 3, "whoever comes back is asked")
    #expect(client.lock.isOpen)
    try await opened(client).close()
  }

  /// It is closed already, and what waits for its turn to open it does not.
  @Test func anAppThatEndsWhileItOpensIsNotOpened() async throws {
    let device = try await phone(nil) { $0.isOn = false }
    let client = device.client
    _ = try await device.open()
    await client.take(.locked)
    #expect(client.isLocked)

    let (turn, next) = AsyncStream<Void>.makeStream()
    let busy = Task { try await client.alone { for await _ in turn {} } }
    await Task.yield()
    let opening = Task { await client.unlock() }
    try await eventually("the owner has answered") {
      device.session.questions.withLock { $0 } == 2
    }
    await client.quit()
    next.finish()
    try await busy.value
    await opening.value
    #expect(client.isLocked)
  }

  // MARK: No lock

  /// An older daemon, a build without the lock, and one that the owner has switched off: the app is the one from before,
  /// to the byte.
  @Test(arguments: [true, false]) func withoutALockNothingIsDifferent(isOff: Bool) async throws {
    let device = try await phone(nil) { $0.isOn = !isOff }
    if !isOff { await daemon.turn { $0.lock = nil } }
    let workspace = try await device.open()
    try await order("send Anna the times", workspace)
    try await arrives(["send Anna the times"], workspace)
    let sent = try #require(await daemon.seen.first { $0.path == route })
    let body = try JSONDecoder().decode(JSONObject.self, from: sent.body)
    #expect(Set(body.keys).isDisjoint(with: ["session", "way"]))
    #expect(faces(device).isEmpty && device.session.questions.withLock { $0 } == 1)
    #expect(await daemon.seen.allSatisfy { !$0.path.hasPrefix("/lock") || $0.path == "/lock" })
    #expect(!workspace.lock!.isOn && !workspace.lock!.isOpen)
    device.session.send(.sleep)
    device.session.send(.active)
    device.session.send(.input)
    try await order("and Ben", workspace)
    try await arrives(["send Anna the times", "and Ben"], workspace)
    #expect(faces(device).isEmpty && device.session.questions.withLock { $0 } == 1)
    if !isOff {
      #expect(workspace.lock?.known == nil && device.identities.load()?.identity?.lock == nil)
    }
    await workspace.close()
  }

  /// A lock that is there for the first time asks nothing until there is an order.
  @Test func aNewLockIsHeardOfAndAsksAtTheFirstOrder() async throws {
    let device = try await phone(nil)
    let workspace = try await device.open()
    try await eventually("heard") { workspace.lock?.isOn == true }
    #expect(faces(device).isEmpty)
    #expect(device.identities.load()?.identity?.lock?.idleMinutes == 240)
    try await order("send Anna the times", workspace)
    try await arrives(["send Anna the times"], workspace)
    #expect(faces(device).count == 1)
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    await workspace.close()
  }

  // MARK: Open

  /// One look opens the app and its session. After it nothing is asked, and nothing asks beside it.
  @Test func oneLookAndThenEverythingGoes() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    #expect(faces(device) == ["Open Xinu Bot"] && device.session.questions.withLock { $0 } == 0)
    for words in ["one", "two", "three"] { try await order(words, workspace) }
    try await arrives(["one", "two", "three"], workspace)
    #expect(faces(device).count == 1)
    #expect(await proofs.count == 3)
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    #expect(await daemon.lock?.openings == 1)
    await workspace.close()
  }

  /// The face works on the phone alone. The opening and the orders travel later, together and in this order.
  @Test func withoutAConnectionTheOpeningGoesBeforeTheOrders() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    try await cutOff(workspace)
    let before = await daemon.seen.count
    device.client.lock.close()
    try await order("one", workspace)
    try await order("two", workspace)
    let queued = try await workspace.store.outbox()
    try #require(queued.count == 3)
    let session = try #require(queued.first?.opens)
    // The app is put away, and the orders keep their proof.
    await device.client.take(.sleep)
    #expect(!device.client.lock.isOpen)
    slept.set(3 * 3600)
    await device.client.take(.active)
    let reopened = try opened(device.client)
    #expect(reopened !== workspace)
    await daemon.turn { $0.unreachable = nil }
    await reopened.retry()
    try await arrives(["one", "two"], reopened)
    // The new opening may go too. Check the original three operations in order.
    let ids = queued.map(\.id)
    let sent = try await daemon.seen.dropFirst(before).compactMap { request -> String? in
      guard request.path == route || request.path == "/lock/unlock" else { return nil }
      let body = try JSONDecoder().decode(JSONObject.self, from: request.body)
      guard case .string(let id)? = body["clientOpId"], ids.contains(id) else { return nil }
      return id
    }
    #expect(sent == ids)
    #expect(await proofs == ["session:\(session)", "session:\(session)"])
    await reopened.close()
  }

  /// After a day the next opening renews the proof even before the connection comes back.
  @Test(arguments: [25, 72]) func afterADayTheFaceIsAskedAndTheMessageGoes(hours: Int) async throws
  {
    let device = try await phone()
    let workspace = try await device.open()
    try await cutOff(workspace)
    try await order("late", workspace)
    let before = try #require(
      try await workspace.store.outbox().first { $0.mutation.kind == .message })
    #expect(before.session != nil)
    device.session.send(.sleep)
    try await eventually("closed") { !device.client.lock.isOpen }
    await device.client.quit()
    slept.set(Double(hours * 3600))
    let again = device.relaunched()
    await again.client.start()
    let later = try opened(again.client)
    let renewed = try #require(try await later.store.outbox().first { $0.id == before.id })
    let session = try #require(renewed.session)
    #expect(session != before.session && session == again.client.lock.session)
    #expect(renewed.blocks == before.blocks)
    await daemon.turn { $0.unreachable = nil }
    await later.retry()
    try await arrives(["late"], later)
    #expect(await daemon.messages.count == 1)
    #expect(await proofs == ["session:\(session)"])
    #expect(faces(again).count == 2)
    await later.close()
  }

  // MARK: Closed again

  /// Only the open app can prove what the owner typed. The daemon checks the card, the operation and the whole answer.
  @Test(arguments: ["open", "closed", "off", "forgotten", "option"])
  func aCardReplyUsesOnlyTheCurrentOpeningForTypedWords(_ state: String) async throws {
    let device = try await phone(state == "off" ? nil : on) { $0.isOn = state != "off" }
    let card = "crd_1"
    let path = "/cards/\(card)/answer"
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .engine,
        body: .question(
          QuestionCard(prompt: "Who is writing?", options: ["Take over"], allowFreeText: true))))
    let workspace = try await device.open()
    if state != "off" {
      try await eventually("opened") { await daemon.lock?.openings == 1 }
    }
    if state == "closed" { device.client.lock.close() }
    if state == "forgotten" { await daemon.turn { $0.lock?.sessions = [:] } }
    let answer =
      state == "option"
      ? JSONValue.object(["option": .string("Take over")])
      : JSONValue.object(["text": .string("I am here.")])
    let op = try await workspace.outbox.enqueue(
      Mutation(
        kind: .answer, route: "POST \(path)", body: ["answer": answer], threadId: thread,
        cardId: card))
    try await eventually("the answer arrived") {
      await daemon.cards.first { $0.id == card }?.state == .resolved
    }
    let sent = try await daemon.seen.filter { $0.path == path }.map {
      try JSONDecoder().decode(CardAnswerRequest.self, from: $0.body)
    }
    #expect(sent.count == (state == "forgotten" ? 2 : 1))
    #expect(sent.allSatisfy { $0.clientOpId == op.uuidString.lowercased() && $0.answer == answer })
    #expect((sent.first?.session != nil) == (state == "open" || state == "forgotten"))
    #expect((sent.last?.session != nil) == (state == "open"))
    #expect(faces(device).count == (state == "off" ? 0 : 1))
    await workspace.close()
  }

  /// "In which house?" goes at once and past the outbox, and is proved like typed words. No other button of the house is.
  @Test(arguments: ["open", "closed", "forgotten", "undo"])
  func theChoiceOfAHouseIsProvedByTheOpenApp(_ state: String) async throws {
    let device = try await phone()
    let card = "crd_1"
    let path = "/cards/\(card)/answer"
    let lake = "dev_01JZ0000000000000000000066"
    let ask = HouseAsk(
      kind: .house, message: "msg_1",
      homes: [HouseAskHome(name: "Home"), HouseAskHome(home: lake, name: "Lake house")],
      parts: [], set: [])
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .engine,
        body: .house(HouseCard(line: "In which house?", parts: [], ask: ask))))
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    if state == "closed" { device.client.lock.close() }
    if state == "forgotten" { await daemon.turn { $0.lock?.sessions = [:] } }
    let answer: JSONValue =
      state == "undo"
      ? .object(["action": .string("undo")])
      : .object(["action": .string("house"), "home": .string(lake)])
    try await workspace.atHome(
      Mutation(
        kind: .answer, route: "POST \(path)", body: ["answer": answer], threadId: thread,
        cardId: card))
    let sent = try await daemon.seen.filter { $0.path == path }.map {
      try JSONDecoder().decode(CardAnswerRequest.self, from: $0.body)
    }
    #expect(sent.allSatisfy { $0.answer == answer })
    // An opening that the daemon does not know proves nothing, and the choice goes once more as it is.
    let isProved = ["open": [true], "forgotten": [true, false]][state] ?? [false]
    #expect(sent.map { $0.session != nil } == isProved)
    #expect(Set(sent.map(\.clientOpId)).count == sent.count)
    #expect(faces(device).count == 1)
    await workspace.close()
  }

  @Test func aWatchMessageNeverBorrowsThePhonesOpening() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    try await workspace.send(
      [.text(TextBlock(text: "lamp on", inputKind: .spoken))], in: thread, way: .watch)
    try await arrives(["lamp on"], workspace)
    #expect(await proofs == ["closed:watch"])
    #expect(faces(device).count == 1)
    await workspace.close()
  }

  @Test(arguments: [SessionEvent.sleep, .locked]) func whoPutsItAwayClosesIt(event: SessionEvent)
    async throws
  {
    let device = try await phone()
    let workspace = try await device.open()
    #expect(device.client.lock.isOpen)
    device.session.send(event)
    try await eventually("closed") { !device.client.lock.isOpen }
    #expect(device.vault.state.withLock { $0.endedLooks.count } == 1)
    await workspace.close()
  }

  @Test func itClosesByItselfAndASendAsksInPlace() async throws {
    let clock = StoppedClock()
    let device = try await phone(
      KnownLock(isOn: true, idleMinutes: 10, hasPin: false, pinRests: false), clock: clock
    ) { $0.idleMinutes = 10 }
    let workspace = try await device.open()
    let limit = Duration.seconds(10 * 60)
    try await eventually("the idle timer is set") { clock.timers.contains(limit) }
    #expect(device.client.lock.isOpen)
    clock.passes(limit)
    try await eventually("the time went by") { !device.client.lock.isOpen }
    #expect(faces(device).count == 1)
    try await order("still here", workspace)
    try await arrives(["still here"], workspace)
    #expect(faces(device) == ["Open Xinu Bot", "Send this"])
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    await workspace.close()
  }

  /// Back in front the phone looks once. Whoever puts that away is not asked again before they order something.
  @Test func comingBackAsksOnce() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    device.session.send(.sleep)
    try await eventually("closed") { !device.client.lock.isOpen }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    device.session.send(.active)
    try await eventually("asked") { faces(device).count == 2 }
    for _ in 0..<3 { device.session.send(.active) }
    device.session.send(.input)
    try await Task.sleep(for: .milliseconds(100))
    #expect(faces(device).count == 2 && !device.client.lock.isOpen)
    #expect(try opened(device.client) === workspace, "the bots stay in sight")
    await workspace.close()
  }

  // MARK: The question is put away

  @Test func whoPutsTheQuestionAwayKeepsTheirWords() async throws {
    let device = try await phone(nil)
    let workspace = try await device.open()
    try await eventually("heard") { workspace.lock?.isOn == true }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await #expect(throws: WorkspaceError.notOpened) { try await order("not yet", workspace) }
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await daemon.messages.isEmpty)
    // The next tap asks again and sends.
    try await order("now", workspace)
    try await arrives(["now"], workspace)
    #expect(faces(device).count == 2)
    await workspace.close()
  }

  @Test(arguments: ["stop", "Stop it!", "don’t"]) func aStopNeverAsks(word: String) async throws {
    let device = try await phone(nil)
    let workspace = try await device.open()
    try await eventually("heard") { workspace.lock?.isOn == true }
    try await order(word, workspace)
    try await arrives([word], workspace)
    #expect(faces(device).isEmpty)
    await workspace.close()
  }

  // MARK: What breaks

  /// No sensor, a changed face, a lid that is closed, a face that is not known: the system asks as it did before, the app
  /// opens, and the orders go without a proof.
  @Test(arguments: ["changed", "resting", "missing", "unknown"])
  func withoutAFaceTheAppIsTheOneFromBefore(why: String) async throws {
    let device = try await phone()
    device.vault.state.withLock {
      switch why {
      case "changed": $0.changeFaces()
      case "resting": $0.isResting = true
      case "missing": $0.approval = [:]
      default: $0.nextPrompt = .fail
      }
    }
    let workspace = try await device.open()
    #expect(device.session.questions.withLock { $0 } == 1)
    if why == "unknown" {
      try await eventually("the Mac hears of it") { await daemon.lock?.unknownFaces == 1 }
      device.vault.state.withLock { $0.nextPrompt = .fail }
    }
    try await order("send Anna the times", workspace)
    try await arrives(["send Anna the times"], workspace)
    #expect(await proofs.isEmpty, "a device that never opened is as before")
    await workspace.close()
  }

  /// Every fault of the opening ends in an order without a proof, and the owner is asked once at most.
  @Test(arguments: [
    ErrorBody(code: .paused, message: "", retryable: true),
    ErrorBody(code: .badSignature, message: "", retryable: false),
    ErrorBody(code: .unsupported, message: "", retryable: false),
  ]) func anOpeningThatIsRefusedHoldsNothingUp(refusal: ErrorBody) async throws {
    let clock = StoppedClock()
    let device = try await phone(clock: clock) { $0.refusesOpenings = refusal }
    let workspace = try await device.open()
    try await order("one", workspace)
    if refusal.retryable {
      // Sending the first message can itself start the next try before the timer rings.
      try await eventually("the opening was refused") {
        if device.client.lock.isRefused { return true }
        if let pause = clock.timers.first(where: { Pauses.refused.steps.contains($0) }) {
          clock.passes(pause)
        }
        return false
      }
    }
    try await arrives(["one"], workspace)
    try await order("two", workspace)
    try await arrives(["one", "two"], workspace)
    #expect(faces(device).count == 1)
    #expect(await proofs.isEmpty)
    await workspace.close()
  }

  /// The daemon has forgotten the session, as after a restore. The look that opened the app is still there, so it opens
  /// another one, and the message goes by itself.
  @Test func aForgottenSessionIsMadeAnewWithoutAQuestion() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    try await order("one", workspace)
    try await arrives(["one"], workspace)
    await daemon.turn { $0.lock?.sessions = [:] }
    try await order("two", workspace)
    try await arrives(["one", "two"], workspace)
    #expect(faces(device).count == 1)
    #expect(await daemon.lock?.openings == 2)
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    await workspace.close()
  }

  /// The same where the system lets one look sign once only: one more look, in place.
  @Test func whereALookDoesNotLastItIsAskedForAgain() async throws {
    let device = try await phone()
    device.vault.state.withLock { $0.looksEndAtOnce = true }
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    await daemon.turn { $0.lock?.sessions = [:] }
    try await order("one", workspace)
    try await arrives(["one"], workspace)
    #expect(faces(device) == ["Open Xinu Bot", "Send what you wrote"])
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    await workspace.close()
  }

  /// A daemon that never takes a proof gets the words without one after the second try. No loop, no loss.
  @Test(arguments: [ErrorCode.badSignature, .needsApproval, .invalidArgument])
  func aProofThatNeverCountsIsLeftOut(code: ErrorCode) async throws {
    let device = try await phone()
    let workspace = try await device.open()
    await daemon.turn {
      $0.beside = { method, path, body in
        guard method == "POST", path == route, body["session"] != nil else { return nil }
        throw Refusal(code, nil, ["reason": .string("app_closed")])
      }
    }
    try await order("one", workspace)
    try await arrives(["one"], workspace)
    #expect(faces(device).count == 1)
    #expect(await daemon.seen.count { $0.path == route } <= 3)
    #expect(await proofs == ["closed:app"])
    await workspace.close()
  }

  @Test(arguments: [true, false]) func whatWaitsCanBeDeletedOrGoWithoutAProof(delete: Bool)
    async throws
  {
    let device = try await phone()
    device.vault.state.withLock { $0.looksEndAtOnce = true }
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    await daemon.turn { $0.lock?.sessions = [:] }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    try await order("one", workspace)
    try await eventually("it waits") {
      try await workspace.store.outbox().map(\.waitsForOwner) == [true]
    }
    let waiting = try #require(try await workspace.store.outbox().first)
    if delete {
      try await workspace.outbox.discard(waiting.id)
      device.vault.state.withLock { $0.nextPrompt = .accept }
      try await order("two", workspace)
      try await arrives(["two"], workspace)
      #expect(await proofs.count == 1)
    } else {
      try await workspace.sendUnproved(waiting.id)
      try await arrives(["one"], workspace)
      #expect(await proofs == ["closed:app"])
    }
    await workspace.close()
  }

  @Test(arguments: [true, false]) func disablingOrRemovingTheLockReleasesTheWholeTalk(removed: Bool)
    async throws
  {
    let device = try await phone()
    device.vault.state.withLock { $0.looksEndAtOnce = true }
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    await daemon.turn { $0.lock?.sessions = [:] }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    try await order("one", workspace)
    try await eventually("the first waits") {
      try await workspace.store.outbox().map(\.waitsForOwner) == [true]
    }
    try await workspace.say("two")
    await daemon.turn {
      if removed { $0.lock = nil } else { $0.lock?.isOn = false }
    }
    await workspace.lookAtLock()
    try await arrives(["one", "two"], workspace)
    #expect(!device.client.lock.isOn)
    #expect(await proofs.isEmpty)
    await workspace.close()
  }

  /// Siri has nobody's face. The words go with the way by which they came.
  @Test func siriNeverAsks() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    device.client.lock.close()
    try await workspace.send(
      [.text(TextBlock(text: "lamp on", inputKind: .spoken))], in: thread, way: .siri)
    try await arrives(["lamp on"], workspace)
    #expect(await proofs == ["closed:siri"])
    #expect(faces(device).count == 1)
    await workspace.close()
  }

  private let handed: [MessageBlock] = [
    .text(TextBlock(text: "Send Robin the door code", inputKind: .typed)),
    .text(TextBlock(text: "A page about doors", inputKind: .quoted)),
  ]

  /// Siri and shortcuts write to a bot, so there is one, and the app has heard of it.
  private func withBot(_ device: Device) async throws -> Workspace {
    await daemon.turn {
      $0.bots = [
        BotRecord(slug: "sage", name: "Sage", state: .active, primary: true, spaces: ["personal"])
      ]
    }
    let workspace = try await device.open()
    try await eventually("the bot and its talk are here") {
      let roster = try await workspace.store.rosterNow()
      return roster?.bots.isEmpty == false && roster?.threads.isEmpty == false
    }
    return workspace
  }

  /// An automation can put a mail where the owner's words belong. Nothing of it is sent or signed, also while the app is
  /// open, and nothing is lost: it stands in the field below what was there.
  @Test(arguments: [true, false]) func whatAShortcutHandsOverWaitsForATap(isOpen: Bool) async throws
  {
    let device = try await phone()
    let workspace = try await withBot(device)
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    if !isOpen { device.client.lock.close() }
    try await workspace.store.write("Milk", in: thread)
    #expect(try await device.client.ask(handed, isHanded: true) == .toSend(thread))
    let field = try await workspace.store.composer(thread).text
    #expect(field.text == "Milk\nSend Robin the door code\nA page about doors")
    let marked = try #require(field.ranges.first)
    #expect(field.ranges.count == 1 && marked.kind == .quoted)
    let units = Array(field.text.utf16)[marked.start..<marked.end]
    #expect(String(decoding: units, as: UTF16.self) == "A page about doors")
    #expect(try await workspace.store.outbox().filter { $0.mutation.kind == .message }.isEmpty)
    #expect(await daemon.messages.isEmpty)
    #expect(await proofs.isEmpty)
    #expect(faces(device).count == 1, "nothing was asked")
    await workspace.close()
  }

  /// What the owner answers to the intent's own question is theirs.
  @Test func whatTheOwnerSaysToTheQuestionGoes() async throws {
    let device = try await phone()
    let workspace = try await withBot(device)
    try await eventually("opened") { await daemon.lock?.openings == 1 }
    let said = MessageBlock.text(TextBlock(text: "lamp on", inputKind: .spoken))
    _ = try await device.client.ask([said], within: .milliseconds(300))
    try await arrives(["lamp on"], workspace)
    await workspace.close()
  }

  /// Shortcuts that the owner has built go on as they did where there is no lock, or where it is off.
  @Test(arguments: [true, false]) func withoutALockAShortcutSendsAsBefore(isOff: Bool) async throws
  {
    let device = try await phone(nil) { $0.isOn = !isOff }
    if !isOff { await daemon.turn { $0.lock = nil } }
    let workspace = try await withBot(device)
    _ = try await device.client.ask(handed, isHanded: true, within: .milliseconds(300))
    try await eventually("it arrives") { await daemon.messages.first?.blocks == handed }
    #expect(try await workspace.store.composer(thread).text.text.isEmpty)
    await workspace.close()
  }

  // MARK: The PIN

  private static let withPin = KnownLock(
    isOn: true, idleMinutes: 240, hasPin: true, pinRests: false)

  @Test func whereNoFaceHelpsThePinDoes() async throws {
    let device = try await phone(Self.withPin) { $0.pin = "482913" }
    device.vault.state.withLock { $0.approval = [:] }
    let workspace = try await device.open()
    let pin = PinPresenter()
    pin.appear()
    defer { pin.disappear() }
    let sending = Task {
      try await workspace.ready(for: [.text(TextBlock(text: "one", inputKind: .typed))], pin: pin)
      try await workspace.say("one")
    }
    try await eventually("asked for the PIN") { pin.question != nil }
    let question = try #require(pin.question)
    await question.type("111222")
    #expect(question.last == .wrong(left: 9))
    await question.type("482913")
    try await sending.value
    try await arrives(["one"], workspace)
    #expect(pin.question == nil)
    #expect(await proofs.allSatisfy { $0.hasPrefix("session:") })
    await workspace.close()
  }

  @Test func aMissingOrDismissedScreenNeverHoldsThePinOpen() async throws {
    let device = try await phone(Self.withPin) { $0.pin = "482913" }
    device.vault.state.withLock { $0.approval = [:] }
    let workspace = try await device.open()
    let pin = PinPresenter()
    let words = [MessageBlock.text(TextBlock(text: "one", inputKind: .typed))]
    let unattended = Task { try await workspace.ready(for: words, pin: pin) }
    try await unattended.value
    #expect(pin.question == nil)
    pin.appear()
    let sending = Task { try await workspace.ready(for: words, pin: pin) }
    try await eventually("asked on this screen") { pin.question != nil }
    pin.disappear()
    await #expect(throws: WorkspaceError.notOpened) { try await sending.value }
    #expect(pin.question == nil && !device.client.lock.isOpen)
    await workspace.close()
  }

  @Test func theLockScreenOpensWithThePin() async throws {
    let device = try await phone(Self.withPin) { $0.pin = "482913" }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await device.client.start()
    guard case .locked = device.client.phase else {
      Issue.record("it stays closed when the question is put away")
      return
    }
    #expect(await device.client.unlock(pin: "000111") == .wrong(left: 9))
    #expect(await device.client.unlock(pin: "482913") == .open)
    let workspace = try opened(device.client)
    try await eventually("live") { workspace.link.isLive }
    try await order("one", workspace)
    try await arrives(["one"], workspace)
    #expect(faces(device).count == 1)
    await workspace.close()
  }

  /// The phone is locked while the Mac still looks at the PIN.
  @Test func aPinFromBeforeTheLastLockOpensNothing() async throws {
    let device = try await phone(Self.withPin) { $0.pin = "482913" }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await device.client.start()
    await daemon.turn { $0.holdsAnswer = "/lock/unlock" }
    let trying = Task { await device.client.unlock(pin: "482913") }
    try await eventually("the Mac has it") {
      await daemon.seen.contains { $0.path == "/lock/unlock" }
    }
    await device.client.take(.locked)
    await daemon.letGo()
    #expect(await trying.value == .failed)
    #expect(device.client.isLocked && !device.client.lock.isOpen)
    #expect(await device.client.unlock(pin: "482913") == .open)
    try await opened(device.client).close()
  }

  /// Too many wrong ones stop the PIN and never the face, and the face lets it work again.
  @Test func aRestingPinIsWokenByTheFace() async throws {
    let device = try await phone(Self.withPin) {
      $0.pin = "482913"
      $0.wrongPins = ["dev_1": 9]
    }
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await device.client.start()
    #expect(await device.client.unlock(pin: "000111") == .rests)
    #expect(device.client.lock.known?.pinRests == true)
    #expect(await device.client.unlock(pin: "482913") == .rests)
    await device.client.unlock()
    let workspace = try opened(device.client)
    try await eventually("it works again") { await daemon.lock?.wrongPins["dev_1"] == 0 }
    await workspace.close()
  }

  @Test func aPinIsSetChangedForgottenAndSwitchedOff() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    #expect(try await workspace.setPin("482913", by: .face, reason: "Set it").state == .set)
    #expect(workspace.lock?.known?.hasPin == true)
    #expect(try await workspace.setPin("730164", by: .old("000000"), reason: "").state == .wrongPin)
    #expect(try await workspace.setPin("730164", by: .old("482913"), reason: "").state == .set)
    #expect(
      try await workspace.setPin("915327", by: .recoveryKey("right key"), reason: "").state == .set)
    await #expect(throws: DaemonError.self) {
      try await workspace.setPin("915327", by: .recoveryKey("wrong key"), reason: "")
    }
    #expect(try await workspace.setPin(nil, by: .face, reason: "Switch it off").state == .off)
    #expect(workspace.lock?.known?.hasPin == false)
    // Each of the two signatures had a look of its own, beside the one that opened the app.
    #expect(faces(device) == ["Open Xinu Bot", "Set it", "Switch it off"])
    await workspace.close()
  }

  // MARK: Settings, requests, and who tried

  @Test func changingIdleTimeKeepsTheOtherPhonesLatestSettings() async throws {
    let device = try await phone(on) { $0.pausesStanding = true }
    let workspace = try await device.open()
    let page = try await workspace.readLock()
    #expect(page.pausesStanding)
    await daemon.turn { $0.lock?.pausesStanding = false }
    let result = try await workspace.setLock(.idle(30), reason: "Change the lock")
    #expect(result.isOn && result.idleMinutes == 30 && !result.pausesStanding)
    await workspace.close()
  }

  @Test func changingAnotherSettingDuringTheLookDoesNotOverwriteIt() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    device.vault.state.withLock { [daemon] state in
      state.whileAsked = { await daemon.turn { $0.lock?.pausesStanding = true } }
    }
    await #expect(throws: WorkspaceError.askedNoLonger) {
      try await workspace.setLock(.idle(30), reason: "Change the lock")
    }
    #expect(await daemon.lock?.pausesStanding == true)
    #expect(await daemon.seen.allSatisfy { $0.path != "/lock/settings" })
    await workspace.close()
  }

  @Test func switchedOffItIsGoneAtOnce() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    let said = try await workspace.setLock(
      .enabled(false), reason: "Turn it off")
    #expect(!said.isOn && !device.client.lock.isOpen && !device.client.lock.isOn)
    try await order("one", workspace)
    try await arrives(["one"], workspace)
    #expect(faces(device) == ["Open Xinu Bot", "Turn it off"])
    #expect(await proofs.isEmpty)
    await workspace.close()
  }

  nonisolated private static func request(_ id: String) -> ClosedRequest {
    ClosedRequest(
      id: id, way: .siri, who: "Your iPhone", bot: "sage", asks: "send Anna the times", at: 1,
      threadId: thread, actions: [], deviceId: "dev_1")
  }

  @Test func whatCameWhileItWasClosedIsAnsweredWithOneTap() async throws {
    let device = try await phone { $0.requests = [Self.request("msg_1"), Self.request("msg_2")] }
    let workspace = try await device.open()
    let waiting = try await workspace.closedRequests()
    #expect(waiting.map(\.id) == ["msg_1", "msg_2"])
    #expect(try await workspace.claim(waiting[0]) == thread)
    try await workspace.deny(waiting[1])
    #expect(await daemon.lock?.claimed == ["msg_1"])
    #expect(await daemon.lock?.denied == ["msg_2"])
    #expect(try await workspace.closedRequests().isEmpty)
    #expect(faces(device).count == 1, "the look that opened the app is enough")
    await workspace.close()
  }

  @Test func whoTriedCanBeKeptOut() async throws {
    let device = try await phone {
      $0.attempts = [
        Attempt(
          id: "att_1", at: 1, way: .telegram, kind: .imitator, who: "Somebody", done: "Nothing.",
          count: 3, next: [.block])
      ]
    }
    let workspace = try await device.open()
    let tried = try #require(try await workspace.attempts().first)
    try await workspace.block(tried, true)
    #expect(try await workspace.attempts().first?.next == [.unblock])
    await workspace.close()
  }

  @Test func whoTriedCanBeRecognizedAndTheChoiceUndone() async throws {
    let device = try await phone {
      $0.attempts = [
        Attempt(
          id: "att_1", at: 1, way: .mail, kind: .lookAlike, who: "Somebody", done: "Nothing.",
          count: 1, next: [.iKnowThem, .block])
      ]
    }
    let workspace = try await device.open()
    let tried = try #require(try await workspace.attempts().first)
    try await workspace.setKnown(tried, true)
    let known = try #require(try await workspace.attempts().first)
    #expect(known.next == [.iDoNotKnowThem, .block])
    try await workspace.setKnown(known, false)
    #expect(try await workspace.attempts().first?.next == tried.next)
    let posts = await daemon.seen.filter {
      $0.method == "POST" && $0.path == "/lock/attempts/att_1/known"
    }
    let choices = try posts.map { try JSONDecoder().decode(KnownRequest.self, from: $0.body) }
    #expect(choices.map(\.known) == [true, false])
    await workspace.close()
  }

  @Test(arguments: [
    "once", "routine", "changed", "madeAgain", "closed", "wrongMessage", "wrongRun", "unapproved",
    "lost",
  ])
  func aTextOrderNeedsTheSameProvedMessageAndWork(_ test: String) async throws {
    let device = try await phone()
    let workspace = try await device.open()
    #expect(workspace.textSigning != nil, "it ships switched on")
    let orders = workspace.textOrders
    orders.signingEnabled = true
    let words = "Text the time to the studio"
    try await order(words, workspace)
    try await arrives([words], workspace)
    try await eventually("the proved order arrived") { orders.changes == 1 }
    let message = try #require(await daemon.messages.first)
    let run = try #require(message.runId)
    let isRoutine = ["routine", "madeAgain", "unapproved"].contains(test)
    let time = slept.date.millis
    let ref = AutomationRef(bot: "sage", slug: "weekly", version: 3, digest: sha256Hex("plan"))
    if test == "routine" || test == "madeAgain" { orders.approved([ref]) }
    let work = TextWorkOrder(
      orderId: "one", workId: isRoutine ? ref.slug : (test == "wrongRun" ? "another" : run),
      revision: isRoutine ? ref.version : 1,
      messageId: test == "wrongMessage" ? "another" : message.id,
      workDigest: isRoutine ? ref.digest : sha256Hex(words), scope: isRoutine ? .routine : .once,
      bot: ref.bot, space: "personal", account: "home", binding: 1, chat: "chat_1",
      participants: ["studio@example.org"], group: false, purpose: words,
      perRun: 1, perDay: 1, issuedAt: time, expiresAt: time + 60_000, epoch: 1, deviceId: "dev_1",
      ownId: isRoutine ? "own_1" : nil)
    let card = TextWorkCard(ordered: true, order: work, state: .pending)
    var returned = card
    if test == "changed" { returned.order.participants = ["other@example.org"] }
    if test == "madeAgain" { returned.order.ownId = "own_2" }
    await daemon.turn { [returned] in
      if test == "lost" { $0.lostRoutes["/text-orders"] = 1 }
      $0.beside = { _, path, _ in
        switch path {
        case "/text-orders":
          return try JSONEncoder().encode(TextWorkList(orders: [returned]))
        case "/text-orders/one/sign": return try JSONEncoder().encode(TextWorkResult(active: true))
        default: return nil
        }
      }
    }
    if test == "lost" {
      await #expect(throws: TransportError.hostSilent) {
        try await workspace.signTextOrder(card) { true }
      }
      try await workspace.signTextOrder(card) { true }
      #expect(await daemon.seen.allSatisfy { $0.path != "/text-orders/one/sign" })
      try await workspace.refreshTextOrders()
      #expect(orders.cards == [card])
      #expect(orders.needsReview(card))
      #expect(orders.interrupted.contains(work.orderId))
      await workspace.touched()
      let before = faces(device).count
      try await workspace.finishTextOrder(card)
      #expect(faces(device).count == before + 1)
      #expect(!orders.needsReview(card))
    } else if test == "changed" || test == "madeAgain" {
      await #expect(throws: WorkspaceError.askedNoLonger) {
        try await workspace.signTextOrder(card) { true }
      }
    } else {
      try await workspace.signTextOrder(card) { test != "closed" }
    }
    if test != "closed" { try await workspace.signTextOrder(card) { true } }
    let sent = await daemon.seen.filter { $0.path == "/text-orders/one/sign" }
    if test == "once" || test == "routine" || test == "lost" {
      #expect(sent.count == 1)
      let post = try #require(sent.first)
      let request = try JSONDecoder().decode(SignTextWork.self, from: post.body)
      let canonical = try canonicalJson(work)
      #expect(request.signed.body == canonical)
      let signed = try JSONDecoder().decode(
        TextWorkOrder.self, from: Data(request.signed.body.utf8))
      #expect(signed.ownId == (isRoutine ? "own_1" : nil))
    } else {
      #expect(sent.isEmpty)
    }
    await workspace.close()
  }

  @Test(arguments: [true, false]) func renewalNeedsTheExactSameTermsAndAnOwnerTap(expired: Bool)
    async throws
  {
    let device = try await phone()
    let workspace = try await device.open()
    workspace.textOrders.signingEnabled = true
    let time = slept.date.millis
    let old = TextWorkOrder(
      orderId: "first", workId: "weekly", revision: 2, messageId: "msg_1",
      workDigest: sha256Hex("plan"), scope: .routine, bot: "sage", space: "personal",
      account: "home", binding: 1, chat: "chat_1", participants: ["one@example.org"],
      group: false, purpose: "Send the time", perRun: 1, perDay: 1, issuedAt: time - 1_000,
      expiresAt: time + 60_000, epoch: 1, deviceId: "dev_1", ownId: "own_1")
    var previous = old
    if expired { previous.expiresAt = time - 1 }
    let active = TextWorkCard(ordered: true, order: previous, state: .active)
    var next = old
    next.orderId = "next"
    next.issuedAt = time
    next.expiresAt = time + 180 * 86_400_000
    let renewal = TextWorkCard(ordered: false, order: next, state: .pending, renewal: true)
    #expect(workspace.renewal(of: active, among: [renewal]) == renewal)
    for change in ["people", "words", "count", "binding", "work", "own", "scope", "exact", "date"] {
      var other = renewal
      switch change {
      case "people": other.order.participants = ["two@example.org"]
      case "words": other.order.purpose += " and place"
      case "count": other.order.perDay += 1
      case "binding": other.order.binding += 1
      case "work": other.order.revision += 1
      case "own": other.order.ownId = "own_2"
      case "scope": other.order.scope = .once
      case "exact": other.order.exactSha256 = sha256Hex("Ten")
      default: other.order.expiresAt += 1
      }
      #expect(workspace.renewal(of: active, among: [other]) == nil)
    }
    // The routine before it had the same name. Its order is not the one that this renews.
    var before = old
    before.orderId = "before"
    before.ownId = "own_0"
    let other = TextWorkCard(ordered: true, order: before, state: .active)
    let available = expired ? [other, renewal] : [other, active, renewal]
    await daemon.turn {
      $0.beside = { _, path, _ in
        switch path {
        case "/text-orders":
          return try JSONEncoder().encode(TextWorkList(orders: available))
        case "/text-orders/next/sign": return try JSONEncoder().encode(TextWorkResult(active: true))
        default: return nil
        }
      }
    }
    try await workspace.signTextOrder(renewal) { true }
    #expect(await daemon.seen.allSatisfy { $0.path != "/text-orders/next/sign" })
    try await workspace.refreshTextOrders()
    await workspace.touched()
    let looks = faces(device).count
    try await workspace.finishTextOrder(renewal)
    #expect(faces(device).count == looks + 1)
    #expect(workspace.textOrders.cards == [other])
    #expect(await daemon.seen.count { $0.path == "/text-orders/next/sign" } == 1)
    await workspace.close()
  }

  @Test(arguments: [true, false]) func anotherDeviceCanStopButNeverSign(pending: Bool) async throws
  {
    let device = try await phone()
    await daemon.turn { $0.settings.isPaused = true }
    let workspace = try await device.open()
    #expect(workspace.link == .paused)
    let orders = workspace.textOrders
    let time = slept.date.millis
    let work = TextWorkOrder(
      orderId: "other", workId: "weekly", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("plan"), scope: .routine, bot: "sage", space: "personal",
      account: "home", binding: 1, chat: "chat_1", participants: ["one@example.org"],
      group: false, purpose: "Send the time", perRun: 1, perDay: 1, issuedAt: time,
      expiresAt: time + 60_000, epoch: 1, deviceId: "dev_2", ownId: "own_1")
    let foreign = TextWorkCard(ordered: true, order: work, state: pending ? .pending : .active)
    var local = foreign
    local.order.orderId = "local"
    local.order.deviceId = workspace.deviceId
    local.state = .pending
    var renewal = foreign
    renewal.order.orderId = "next"
    renewal.state = .pending
    renewal.ordered = false
    renewal.renewal = true
    renewal.order.issuedAt += 1
    renewal.order.expiresAt += 60_000
    let list = TextWorkList(orders: pending ? [foreign, local] : [foreign, renewal, local])
    await daemon.turn {
      $0.beside = { _, path, _ in
        switch path {
        case "/text-orders": return try JSONEncoder().encode(list)
        case "/text-orders/other/revoke":
          return try JSONEncoder().encode(TextWorkResult(active: false))
        default: return nil
        }
      }
    }
    try await workspace.refreshTextOrders()
    #expect(orders.cards == list.orders && !orders.needsReview(local))
    let before = faces(device).count
    orders.signingEnabled = true
    #expect(!orders.needsReview(foreign) && orders.needsReview(local))
    #expect(!orders.needsReview(renewal))
    #expect(workspace.renewal(of: foreign, among: list.orders) == nil)
    try await workspace.signTextOrder(foreign) { true }
    await #expect(throws: WorkspaceError.askedNoLonger) {
      try await workspace.finishTextOrder(foreign)
    }
    orders.signingEnabled = false
    try await workspace.takeBackText(foreign)
    #expect(orders.cards == [local])
    #expect(faces(device).count == before)
    let posts = await daemon.seen.filter {
      $0.method == "POST" && $0.path.hasPrefix("/text-orders/")
    }
    #expect(posts.map(\.path) == ["/text-orders/other/revoke"])
    await workspace.close()
  }

  @Test(arguments: [true, false]) func takeBackWaitsForTheHost(confirmed: Bool) async throws {
    let device = try await phone()
    let workspace = try await device.open()
    let orders = workspace.textOrders
    let work = TextWorkOrder(
      orderId: "one", workId: "run_1", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("Send the time"), scope: .once, bot: "sage", space: "personal",
      account: "home", binding: 1, chat: "chat_1", participants: ["one@example.org"],
      group: false, purpose: "Send the time", perRun: 1, perDay: 1, issuedAt: slept.date.millis,
      expiresAt: slept.date.millis + 60_000, epoch: 1, deviceId: "dev_1")
    let card = TextWorkCard(ordered: true, order: work, state: confirmed ? .active : .pending)
    await daemon.turn {
      $0.holds = "/text-orders/one/revoke"
      $0.beside = { method, path, _ in
        if path == "/text-orders" { return try JSONEncoder().encode(TextWorkList(orders: [card])) }
        guard method == "POST", path == "/text-orders/one/revoke" else { return nil }
        return try JSONEncoder().encode(TextWorkResult(active: !confirmed))
      }
    }
    try await workspace.refreshTextOrders()
    let stopping = Task { try await workspace.takeBackText(card) }
    do {
      try await eventually("the stop is on its way") {
        await daemon.seen.contains { $0.path == "/text-orders/one/revoke" }
      }
      try await workspace.refreshTextOrders()
      #expect(orders.stopState(card) == .sending && orders.cards == [card])
      if confirmed {
        await daemon.turn {
          $0.beside = { _, path, _ in
            guard path == "/text-orders/one/revoke" else { return nil }
            return try JSONEncoder().encode(TextWorkResult(active: false))
          }
        }
        try await workspace.refreshTextOrders()
        #expect(orders.cards.isEmpty && orders.unlistedStop == .sending)
      }
    } catch {
      await daemon.letGo()
      throw error
    }
    await daemon.letGo()
    if confirmed {
      try await stopping.value
    } else {
      await #expect(throws: DaemonError.unreadable) { try await stopping.value }
      try await workspace.refreshTextOrders()
      orders.signingEnabled = true
      #expect(orders.stopState(card) == .retry && !orders.needsReview(card))
      await daemon.turn {
        $0.beside = { _, path, _ in
          guard path == "/text-orders/one/revoke" else { return nil }
          return try JSONEncoder().encode(TextWorkResult(active: false))
        }
      }
      try await workspace.takeBackText(card)
    }
    #expect(orders.cards.isEmpty && orders.stopState(card) == nil && orders.unlistedStop == nil)
    #expect(await daemon.seen.count { $0.path.hasSuffix("/revoke") } == (confirmed ? 1 : 2))
    await workspace.close()
  }

  /// A purge takes the words of an order that still ends, and with them its row. `asked`: the stop was asked for here,
  /// or the list only said that the order ends.
  @Test(arguments: [true, false]) func aStopStaysUntilTheHostConfirmsIt(asked: Bool) async throws {
    let device = try await phone()
    let workspace = try await device.open()
    let orders = workspace.textOrders
    let work = TextWorkOrder(
      orderId: "one", workId: "weekly", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("plan"), scope: .routine, bot: "sage", space: "personal",
      account: "home", binding: 1, chat: "chat_1", participants: ["one@example.org"],
      group: false, purpose: "Send the time", perRun: 1, perDay: 1, issuedAt: slept.date.millis,
      expiresAt: slept.date.millis + 60_000, epoch: 1, deviceId: "dev_1", ownId: "own_1")
    let card = TextWorkCard(ordered: true, order: work, state: asked ? .active : .ending)
    func answers(_ list: [TextWorkCard], stopped: Bool) async {
      await daemon.turn {
        $0.beside = { _, path, _ in
          switch path {
          case "/text-orders": return try JSONEncoder().encode(TextWorkList(orders: list))
          case "/text-orders/one/revoke":
            return try JSONEncoder().encode(TextWorkResult(active: !stopped))
          default: return nil
          }
        }
      }
    }
    func stops() async -> Int { await daemon.seen.count { $0.path == "/text-orders/one/revoke" } }

    await answers([card], stopped: false)
    try await workspace.refreshTextOrders()
    if asked {
      await #expect(throws: DaemonError.unreadable) { try await workspace.takeBackText(card) }
    }
    let first = asked ? 1 : 0
    #expect(orders.stopState(card) == .retry && orders.unlistedStop == nil)

    await answers([], stopped: false)
    for _ in 0..<2 {
      try await workspace.refreshTextOrders()
      #expect(orders.cards.isEmpty && orders.unlistedStop == .retry)
    }
    #expect(await stops() == first)
    try await workspace.checkTextOrders()
    #expect(orders.unlistedStop == .retry, "the Host has not confirmed it")
    #expect(await stops() == first + 1)

    await answers([], stopped: true)
    try await workspace.checkTextOrders()
    #expect(orders.unlistedStop == nil)
    try await workspace.checkTextOrders()
    #expect(await stops() == first + 2, "a confirmed stop is not asked for again")
    await workspace.close()
  }

  // MARK: One look for several signatures

  /// Even in an open app, confirming the home network asks at the tap (R-464).
  @Test func cancellingTheHomeNetworkSignatureLeavesItUnconfirmed() async throws {
    let device = try await phone()
    let workspace = try await device.open()
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    let home = OwnerHouseNetwork(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", mark: "one", at: 5)
    await #expect(throws: WorkspaceError.notSigned) {
      try await workspace.submit(.houseNetwork(home), reason: "This is my home")
    }
    #expect(faces(device) == ["Open Xinu Bot", "This is my home"])
    #expect(await daemon.seen.allSatisfy { $0.path != "/house/network" })
    await workspace.close()
  }

  @Test(arguments: [true, false]) func aSheetTakesTheLookThatOpenedTheApp(lasts: Bool) async throws
  {
    let device = try await phone()
    device.vault.state.withLock { $0.looksEndAtOnce = !lasts }
    let workspace = try await device.open()
    await daemon.turn { $0.settings.isPaused = true }
    for _ in 0..<2 {
      _ = try? await workspace.submit(
        .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "Go on")
    }
    #expect(faces(device).count == (lasts ? 1 : 3))
    #expect(device.vault.state.withLock { $0.signedByLook } == (lasts ? 2 : 0))
    await workspace.close()
  }
}
