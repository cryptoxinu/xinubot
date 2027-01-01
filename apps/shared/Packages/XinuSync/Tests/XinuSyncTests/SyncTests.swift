import Foundation
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

@MainActor @Suite(.serialized) struct SyncProperty {
  /// Random cuts, lost answers and old frames. The mirror ends as the daemon's log, once each and in order, and what
  /// the owner said is all in it: a word that was lost on the way is missing on both sides, and they would agree.
  @Test(arguments: [1, 2, 3] as [UInt64])
  func cutsLoseAndDoubleNothing(seed: UInt64) async throws {
    var random = Seeded(state: seed)
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let cuts = 200
    var said: [String] = []
    for n in 0..<cuts {
      switch Int.random(in: 0..<3, using: &random) {
      case 0:
        said.append("mine \(n)")
        try await workspace.say("mine \(n)")
      case 1: await daemon.turn { $0.loseAnswers = 1 }
      default: break
      }
      let count = Int.random(in: 1...3, using: &random)
      for part in 0..<count {
        await daemon.add(message: await botMessage("bot \(n).\(part)", daemon))
      }
      if Bool.random(using: &random), let old = await daemon.log.randomElement(using: &random) {
        await daemon.pushRaw(String(decoding: try JSONEncoder().encode(old), as: UTF8.self))
      }
      await daemon.cut()
      if n % 10 == 0 { try await Task.sleep(for: .milliseconds(3)) }
      if try await workspace.store.outbox().count > 40 {
        try await eventually("the outbox empties") {
          try await workspace.store.outbox().count < 10
        }
      }
    }
    try await eventually("both agree") {
      let waiting = try await workspace.store.outbox()
      let head = await daemon.log.last?.seq
      let last = try await workspace.store.link().lastSeq
      return waiting.isEmpty && last == head
    }
    let expected = await daemon.messages.map(\.id)
    let got = try await workspace.store.thread(thread, limit: 10_000).messages.map(\.id)
    #expect(got == expected.sorted())
    #expect(!said.isEmpty)
    #expect(try await workspace.texts(of: .owner) == said)
    let taken = await daemon.messages.filter { $0.role == .owner }.flatMap(\.blocks).compactMap {
      if case .text(let block) = $0 { block.text } else { nil }
    }
    #expect(taken == said)
    #expect(await daemon.cuts > 0)
    await workspace.close()
  }

  @Test func thePhoneHearsOfEachConnectionOnceAlsoAfterASnapshot() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    await daemon.turn { $0.holds = "/hello" }
    await device.client.start()
    let workspace = try opened(device.client)
    var connections = 0
    workspace.onLive = { connections += 1 }
    await daemon.letGo()
    try await eventually("the first connection") { connections == 1 && workspace.link.isLive }

    // Another visit replaces the listener. It must not register a second engine callback.
    var later = 0
    workspace.onLive = { later += 1 }
    for expected in 1...2 {
      try await workspace.store.askForSnapshot()
      await daemon.cut(TransportError.closed(4409))
      try await eventually("the next connection") { later >= expected }
      #expect(later == expected)
      #expect(connections == 1)
      #expect(workspace.link == .live)
      #expect(await daemon.openings == expected + 1)
    }
    await workspace.close()
    #expect(workspace.onLive == nil)
  }

  @Test func aCursorThatIsTooOldReadsASnapshot() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await workspace.pauseSync()
    for n in 0..<5 { await daemon.add(message: await botMessage("late \(n)", daemon)) }
    await daemon.turn { $0.oldest = $0.log.last!.seq }
    await workspace.resumeSync()
    try await eventually("the snapshot is in") { try await workspace.texts().count == 5 }
    await daemon.add(message: await botMessage("after", daemon))
    try await eventually("later events follow") { try await workspace.texts().last == "after" }
  }

  /// The snapshot is gone after its first part. Nothing of it is stored, and the next one is read to its end.
  @Test func aSnapshotInPartsIsStoredWhole() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    for n in 0..<7 { await daemon.add(message: await botMessage("old \(n)", daemon)) }
    await daemon.turn {
      $0.partSize = 2
      $0.losesSnapshot = true
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    #expect(try await workspace.texts() == (0..<7).map { "old \($0)" })
    #expect(await daemon.seen.filter { $0.path.hasPrefix("/snapshot?ledger") }.count == 2)
    let head = await daemon.log.last?.seq
    #expect(try await workspace.store.link().lastSeq == head)
    await workspace.close()
  }

  @Test func nothingTheOwnerChangedElsewhereFallsBetweenTwoReads() async throws {
    let daemon = FakeDaemon()
    let mark = { @Sendable (seq: Int64) in JSONValue.object(["seq": .integer(seq)]) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.pauseSync()
    await daemon.turn {
      $0.partSize = 2
      for n in 0..<5 { $0.store("read:thr_\(n)", mark(1), "dev_2") }
      $0.changesWhileOpening = ["read:thr_late": mark(9)]
    }
    await workspace.resumeSync()
    try await eventually("all of it is here") {
      try await workspace.store.link().stateSeq == 6
    }
    for key in (0..<5).map({ "read:thr_\($0)" }) + ["read:thr_late"] {
      #expect(try await workspace.store.state(key) != nil, "\(key)")
    }
    await workspace.close()
  }

  @Test func aCardThisVersionCannotReadIsKept() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let seq = await daemon.log.last!.seq + 1
    await daemon.pushRaw(
      """
      {"seq":\(seq),"threadId":"\(thread)","at":1,"type":"card.created","payload":{"card":{"id":"crd_1",
      "threadId":"\(thread)","state":"open","createdBy":"bot","kind":"question","body":{"later":true}}}}
      """)
    try await eventually("the card is there") {
      try await workspace.store.card("crd_1")?.kind == "unreadable:question"
    }
  }
}

@MainActor @Suite struct ReconnectAndTrust {
  @Test func anImpostorGetsNothingPrivate() async throws {
    let daemon = FakeDaemon()
    await daemon.turn { $0.impostor = true }
    let device = try await Device(daemon, id: "dev_1")
    await device.client.start()
    let workspace = try opened(device.client)
    try await workspace.outbox.enqueue(Mutation(kind: .message, route: "POST /threads/x/messages"))
    try await eventually("it says so") { workspace.link == .notVerified }
    #expect(await daemon.seen.isEmpty)
    #expect(try await workspace.store.outbox().count == 1)
  }

  @Test func everyTryIsSignedAfresh() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.loseAnswers = 2 }
    try await workspace.say("once")
    try await eventually("it arrives") { try await workspace.texts() == ["once"] }
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    let tries = await daemon.seen.filter { $0.path.hasSuffix("/messages") }
    #expect(Set(tries.map(\.nonce)).count == tries.count)
    #expect(Set(tries.map(\.body)).count == 1)
    #expect(await daemon.messages.count == 1)
  }

  /// A repeat with other bytes is another operation to the daemon.
  @Test func aRepeatIsTheSameBytes() throws {
    let names = (0..<20).map { "key\($0)" }
    let body = JSONValue.object(
      Dictionary(uniqueKeysWithValues: names.map { ($0, .string("a/b")) }))
    let text = String(decoding: try Daemon.bytes(body), as: UTF8.self)
    #expect(text == "{" + names.sorted().map { #""\#($0)":"a/b""# }.joined(separator: ",") + "}")
  }

  @Test func aTapThatLosesItsAnswerCountsOnce() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.loseAnswers = 1 }
    let made = try await workspace.newThread(bot: "sage", space: "personal")
    #expect(await daemon.threads.map(\.id) == [made.id])
  }

  @Test func aThreadGoesOnFromAMessage() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread(thread))
    let said = await botMessage("here", daemon)
    await daemon.add(message: said)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let old = try #require(await daemon.threads.first)
    let made = try await workspace.newThread(bot: old.bot, space: old.space, from: said.id)
    #expect(made.forkedFrom?.messageId == said.id && made.forkedFrom?.threadId == old.id)
    let plain = try await workspace.newThread(bot: old.bot, space: old.space)
    #expect(plain.forkedFrom == nil)
    await workspace.close()
  }

  @Test func aBusyMacIsNoNews() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let states = await workspace.engine.state
    let told = Task {
      var told: [LinkState] = []
      for await state in states {
        told.append(state)
        if told.count > 1, state.isLive { break }
      }
      return told
    }
    await daemon.turn {
      $0.busyFor = 3
      $0.cut()
    }
    #expect(await told.value.allSatisfy { $0 == .live || $0 == .connecting })
  }

  /// What counts is how long the link is gone, and not how long ago the app was opened.
  @Test func aCutAfterALongTimeIsNoNews() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let quiet = Duration.milliseconds(100)
    await workspace.engine.stayQuiet(for: quiet)
    let opened = ContinuousClock.now
    try await eventually("it is open longer than that") {
      opened.duration(to: .now) > quiet
    }
    let states = await workspace.engine.state
    let told = Task {
      var told: [LinkState] = []
      for await state in states {
        told.append(state)
        if told.count > 1, state.isLive { break }
      }
      return told
    }
    await daemon.turn { $0.cut() }
    #expect(await told.value.allSatisfy { $0 == .live || $0 == .connecting })
    await daemon.turn { $0.loseAnswers = 1 }
    _ = try await workspace.newThread(bot: "sage", space: "personal")
  }

  /// The greeting goes well each time and nothing after it does. Such a server is asked less and less, or a phone would
  /// be empty by the evening.
  @Test(arguments: FakeDaemon.Broken.connecting)
  func aHalfBrokenServerIsAskedLessAndLess(how: FakeDaemon.Broken) async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let clock = NotingClock()
    let device = try await Device(daemon, id: "dev_1", clock: clock)
    let workspace = try await device.open()
    let (seen, waits) = (await daemon.seen.count, clock.waits.count)
    await daemon.turn {
      $0.broken = how
      $0.cut()
    }
    // It also looks for an idle owner after 60 seconds.
    func pauses() -> [Duration] { clock.waits.dropFirst(waits).filter { $0 != .seconds(60) } }
    try await eventually("it goes on trying") { pauses().count >= 9 }
    let all = pauses()
    try #require(all.count >= 9)
    let tries = await daemon.seen.count - seen
    #expect(all[6...].allSatisfy { $0 >= .seconds(12) }, "\(all)")
    #expect(tries <= 12 * (all.count + 2), "\(tries) requests in \(all.count) tries")
    await daemon.turn { $0.broken = nil }
    await workspace.retry()
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
  }

  /// An order that reaches the Mac when it no longer counts as said in the open app is neither refused nor lost (R-703).
  @Test func aMessageThatNeedsTheOwnersFaceGoesAfterIt() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.lock = FakeLock() }
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    // Without a lock there is no face to wait for, and the app sends it again at once.
    try await eventually("it knows of the lock") { workspace.lock?.isOn == true }
    // The owner puts the question away, should it come.
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    let route = "/threads/\(thread)/messages"
    let closed = ErrorBody(
      code: .needsApproval, message: "", retryable: false,
      details: ["reason": .string("app_closed")])
    await daemon.turn { $0.refusals = [route: closed] }
    try await workspace.say("send Anna the times")
    try await eventually("it waits") {
      try await workspace.store.outbox().map(\.waitsForOwner) == [true]
    }
    #expect(await daemon.messages.isEmpty)
    await daemon.turn { $0.refusals = [:] }
    try await workspace.store.ownerIsHere()
    await workspace.engine.flush()
    try await eventually("it arrives") { try await workspace.texts() == ["send Anna the times"] }
    #expect(await daemon.messages.count == 1)
    await workspace.close()
  }

  /// The same for one message that the daemon refuses for now, each time.
  @Test func whatIsRefusedForNowGoesLessAndLessOften() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let clock = NotingClock()
    let workspace = try await Device(daemon, id: "dev_1", clock: clock).open()
    let refusal = ErrorBody(code: .paused, message: "", retryable: true)
    await daemon.turn { $0.refusals["/threads/\(thread)/messages"] = refusal }
    try await workspace.say("later")
    try await eventually("the longest wait") {
      clock.waits.count { $0 == Pauses.refused.steps.last } >= 2
    }
    await daemon.turn { $0.refusals = [:] }
    try await eventually("sent") { try await workspace.texts() == ["later"] }
    await workspace.close()
  }

  /// Each flush and each new value is one more try, and never one more timer.
  @Test func aRefusalForNowSetsOneTimer() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let clock = StoppedClock()
    let workspace = try await Device(daemon, id: "dev_1", clock: clock).open()
    let refusal = ErrorBody(code: .paused, message: "", retryable: true)
    let route = "/threads/\(thread)/messages"
    await daemon.turn { $0.refusals = [route: refusal, "/state/roster": refusal] }
    let longest = try #require(Pauses.refused.steps.last)
    func tries(_ path: String) async -> Int { await daemon.seen.count { $0.path == path } }
    try await workspace.say("later")
    for n in 1...6 {
      let (messages, rosters) = await (tries(route), tries("/state/roster"))
      // One that comes while another is on its way joins that one, as with the flush of the app once it is live. So
      // it is asked for until each went once more.
      try await eventually("try \(n)") {
        await workspace.ownerState.put(.roster, .object(["n": .integer(Int64(n))]))
        await workspace.engine.flush()
        let (moreMessages, moreRosters) = await (tries(route), tries("/state/roster"))
        return moreMessages > messages && moreRosters > rosters
      }
    }
    try await eventually("one for the lane, one for the key and one for the line") {
      clock.timers.count { $0 == longest } == 2 && clock.looks == 1
    }
    await workspace.pauseSync()
    try await eventually("a closed app waits for no lane") {
      clock.timers.count { $0 == longest } <= 1
    }
    await workspace.close()
  }

  /// The system can call a request cancelled when only its connection was closed.
  @Test func aCancelledRequestDoesNotEndTheLoop() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    let before = await daemon.openings
    await daemon.cut(CancellationError())
    try await eventually("a new stream") { await daemon.openings > before }
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
  }

  /// The host takes the stream and says nothing. Neither a locked phone nor a new way waits for it.
  @Test func aStreamWithoutAWordHoldsNothingUp() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    func opensAgain(_ why: Comment, _ cause: () async -> Void) async throws {
      let before = await daemon.openings
      await cause()
      try await eventually(why) { await daemon.openings > before }
    }
    await daemon.turn { $0.isMuteOnStreams = true }
    try await opensAgain("it waits") { await daemon.cut() }
    try await opensAgain("another network") { daemon.way.change() }
    let ended = Mutex(false)
    Task {
      await workspace.pauseSync()
      ended.withLock { $0 = true }
    }
    try await eventually("the app is closed at once") { ended.withLock { $0 } }
    await daemon.turn { $0.isMuteOnStreams = false }
    try await opensAgain("back in front") { await workspace.resumeSync() }
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
  }

  /// The host took the stream and went away before its first word. Nothing else happens, and it is asked for again.
  @Test func aStreamThatNeverBeginsIsAskedForAgain() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.engine.opens(within: .milliseconds(200))
    let before = await daemon.openings
    await daemon.turn {
      $0.isMuteOnStreams = true
      $0.cut()
    }
    try await eventually("it waits") { await daemon.openings > before }
    await daemon.turn { $0.isMuteOnStreams = false }
    try await eventually("live again") {
      await daemon.openings >= before + 2 && workspace.link.isLive
    }
    await workspace.close()
  }

  /// An update waits for the owner, so the Mac takes nothing. What they did meanwhile is not lost by that.
  @Test func whatAWaitingUpdateRefusesGoesLater() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.run("run_1", .running, in: thread) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    // The Mac comes into this state while the outbox is being sent.
    let messages = "/threads/\(thread)/messages"
    await daemon.turn {
      $0.refusals[messages] = ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: ["reason": .string("update_waits")])
    }
    try await workspace.say("later")
    try await eventually("it was refused") {
      await daemon.seen.contains { $0.path == messages }
    }
    await workspace.pauseSync()
    try await workspace.cancel(run: "run_1", in: thread)
    try await workspace.outbox.enqueue(
      Mutation(kind: .denial, route: "POST /actions/act_1/decision"))
    await daemon.turn {
      $0.refusals = [:]
      $0.waitsForUpdate = true
    }
    let asked = await daemon.seen.count { $0.path == "/runs/run_1/cancel" }
    await workspace.resumeSync()
    try await eventually("it says for what") { workspace.link == .updateWaits }
    #expect(await daemon.seen.count { $0.path == "/runs/run_1/cancel" } > asked)
    #expect(try await workspace.store.outbox().allSatisfy { $0.lastError == nil })
    #expect(try await workspace.store.outbox().count == 3)
    await daemon.turn { $0.waitsForUpdate = false }
    try await eventually("each arrives") {
      let stopped = await daemon.log.count {
        if case .runState(let run) = $0.payload { run.state == .cancelled } else { false }
      }
      let texts = try await workspace.texts()
      return stopped == 1 && texts == ["later"]
    }
    await workspace.close()
  }

  /// A file is brought apart from its message, and the message does not suffer for it.
  @Test func aFileThatAWaitingUpdateRefusesGoesLater() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn {
      $0.refusals["/blobs"] = ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: ["reason": .string("update_waits")])
    }
    let file = try await workspace.attach(Data("one".utf8), name: "1.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("it was refused") {
      await daemon.seen.contains { $0.path == "/blobs" }
    }
    await daemon.turn { $0.refusals = [:] }
    try await eventually("both arrive") { await daemon.messages.count == 1 }
    await workspace.close()
  }

  /// The change of the number was an event that the snapshot has passed.
  @Test func aSnapshotCorrectsTheNumberOnTheIcon() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await workspace.pauseSync()
    device.notifier.setBadge(3)
    await daemon.add(message: await botMessage("late", daemon))
    await daemon.turn { $0.oldest = $0.log.last!.seq + 1 }
    await workspace.resumeSync()
    try await eventually("no number") { device.notifier.state.withLock { $0.badge } == 0 }
    await workspace.close()
  }

  /// A snapshot gives no numbers, and without one a talk shows no dot. All are asked, and one whose last events hold no
  /// message keeps none of the others waiting.
  @Test func aNewDeviceLearnsWhatIsUnreadInEachTalk() async throws {
    let daemon = FakeDaemon()
    let ids = (10..<55).map { "thr_01JZ00000000000000000000\($0)" }
    for id in ids {
      await daemon.add(thread: plainThread(id))
      var message = await botMessage("hello", daemon)
      message.threadId = id
      await daemon.add(message: message)
    }
    let quiet = try #require(ids.last)
    await daemon.turn {
      for _ in 0..<100 {
        $0.append(.threadUpdated(ThreadChanged(thread: plainThread(quiet))), in: quiet)
      }
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await eventually("all but the quiet one") {
      try await workspace.store.threadsWithoutSeq(limit: 100) == [quiet]
    }
    let asked = await daemon.seen.count { $0.path.hasPrefix("/threads/\(quiet)/events") }
    #expect(asked == 1)
    await workspace.close()
  }

  @Test func manyChangesOfBotsReadTheListOnce() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.pauseSync()
    await daemon.turn {
      for n in 0..<5 {
        $0.append(
          .botChanged(HomeChanged(bot: "sage", path: "SOUL.md", commit: "\(n)")), in: nil)
      }
    }
    let read = { await daemon.seen.count { $0.path == "/bots" } }
    let before = await read()
    await workspace.resumeSync()
    try await eventually("live") { workspace.link.isLive }
    #expect(await read() == before + 1)
    await workspace.close()
  }

  /// Whoever has given up on a word hears no answer to it. The connection that others use goes on.
  @Test func aWordThatWasGivenUpClosesNoConnection() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn {
      $0.holds = "/pause"
      $0.lostRoutes = ["/pause": .max]
    }
    let before = await daemon.openings
    let engine = workspace.engine
    let word = Task { try await engine.now(Mutation(kind: .other, route: "POST /pause")) }
    try await eventually("it is on its way") { await daemon.seen.contains { $0.path == "/pause" } }
    word.cancel()
    await daemon.letGo()
    await #expect(throws: NoWord()) { try await word.value }
    try await Task.sleep(for: .milliseconds(300))
    #expect(await daemon.openings == before)
    await workspace.close()
  }

  /// The Mac did it, and its answer never came. Nobody may say then that nothing was done.
  @Test func whatLeftAndWasNotAnsweredIsNotCalledUndone() async throws {
    let daemon = FakeDaemon()
    let workspace = try await Device(daemon, id: "dev_1").open()
    let pause = Mutation(kind: .other, route: "POST /pause")
    await daemon.turn { $0.lostRoutes = ["/pause": .max] }
    await #expect(throws: NoWord()) {
      try await workspace.engine.now(pause, patience: .milliseconds(500))
    }
    #expect(await daemon.settings.isPaused)
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("the link is gone") {
      !workspace.link.isLive && workspace.link != .connecting
    }
    await #expect(throws: TransportError.hostSilent, "nothing left this device") {
      try await workspace.engine.now(pause, patience: .milliseconds(500))
    }
    await workspace.close()
  }

  /// The greeting is enough for Stop and Deny, also when reading what was missed fails each time.
  @Test func stopWaitsForNoCatchUp() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.run("run_1", .running, in: thread) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.pauseSync()
    try await workspace.cancel(run: "run_1", in: thread)
    try await workspace.say("this waits")
    await daemon.turn { $0.broken = .alwaysTooOld }
    let before = await daemon.seen.count
    await workspace.resumeSync()
    try await eventually("it stops") {
      await daemon.log.contains {
        if case .runState(let run) = $0.payload { run.state == .cancelled } else { false }
      }
    }
    #expect(!workspace.link.isLive)
    let after = await daemon.seen.dropFirst(before).map(\.path)
    #expect(after.first == "/runs/run_1/cancel")
    #expect(await daemon.messages.isEmpty)
    // The same for a tap while it goes on trying.
    await daemon.turn { $0.run("run_2", .running, in: thread) }
    try await workspace.cancel(run: "run_2", in: thread)
    try await eventually("it stops too") {
      await daemon.seen.contains { $0.path == "/runs/run_2/cancel" }
    }
    await daemon.turn { $0.broken = nil }
    try await eventually("then the rest") { await daemon.messages.count == 1 }
    await workspace.close()
  }

  /// The daemon refuses a time from before its own start, and says its time with it.
  @Test func onlyARealDifferenceOfTheClocksIsTold() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    func refuse(at time: Date) async {
      await daemon.turn {
        $0.refusalsAreSigned = false
        $0.refusals["/sync"] = ErrorBody(
          code: .unauthenticated, message: "", retryable: false,
          details: ["now": .integer(Int64(time.millis))])
        $0.cut()
      }
    }
    await refuse(at: Date())
    try await eventually("it tries") {
      await daemon.seen.filter { $0.path.hasPrefix("/sync") }.count > 2
    }
    #expect(workspace.link == .connecting || workspace.link == .live)
    await refuse(at: Date(timeIntervalSinceNow: 300))
    try await eventually("the clocks") {
      if case .clock(let seconds) = workspace.link { abs(seconds - 300) < 5 } else { false }
    }
  }

  /// Two answers about the clocks, and then no more until the clock changes or the owner asks.
  @Test func aWrongClockIsNotAskedAgainAndAgain() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn {
      $0.refusalsAreSigned = false
      $0.refusals["/sync"] = ErrorBody(
        code: .unauthenticated, message: "", retryable: false,
        details: ["now": .integer(Int64(Date(timeIntervalSinceNow: 300).millis))])
      $0.cut()
    }
    let ending = Mutex(false)
    Task {
      await workspace.engine.gaveUp()
      ending.withLock { $0 = true }
    }
    try await eventually("no try follows") { ending.withLock { $0 } }
    guard case .clock = workspace.link else {
      Issue.record("\(workspace.link)")
      return
    }
    await daemon.turn { $0.refusals = [:] }
    await workspace.engine.clockChanged()
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
  }

  @Test func anEmptyPageEndsTheSearchForOlderEvents() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn { $0.broken = .emptyHistory }
    let more = try await workspace.older(thread, before: nil)
    #expect(!more)
    #expect(try await workspace.store.thread(thread).older == nil)
    await workspace.close()
  }

  /// A link to a card that waits, on a device that has only the end of a long talk. No connection and no end of the
  /// looking says that it is gone.
  @Test func aCardThatWasNotFoundYetIsNotCalledGone() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.add(
      card: CardRecord(
        id: "crd_1", threadId: thread, state: .resolved, createdBy: .bot,
        body: .text(TextCard(markdown: "The boat leaves at noon"))))
    for n in 0..<350 {
      await daemon.add(
        message: MessageRecord(
          id: "msg_\(n)", threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: "Later \(n)"))], origin: .agent, createdAt: 0))
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await eventually("the end of the talk is here") {
      try await workspace.store.firstSeq(of: thread) != nil
    }
    #expect(try await workspace.store.card("crd_1") == nil)
    func look(for id: CardId = "crd_1", pages: Int = 1) async -> String {
      switch await workspace.find(id, in: thread, within: .milliseconds(100), pages: pages) {
      case .here(let card): card.id
      case .gone: "gone"
      case .notYet: "not yet"
      }
    }
    #expect(await look() == "not yet", "there is more to read")
    await daemon.turn {
      $0.refusals["/threads"] = ErrorBody(code: .toolFailed, message: "", retryable: true)
    }
    #expect(await look(pages: 20) == "not yet", "a page was lost")
    await daemon.turn {
      $0.refusals = [:]
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("cut off") { !workspace.link.isLive }
    #expect(await look(pages: 20) == "not yet", "nobody could be asked")
    await daemon.turn { $0.unreachable = nil }
    try await eventually("live again") { workspace.link.isLive }
    #expect(await look(pages: 20) == "crd_1")
    #expect(await look(for: "crd_2", pages: 20) == "gone", "all of the talk was read")
    await daemon.turn {
      $0.refusals["/threads"] = ErrorBody(code: .notFound, message: "", retryable: false)
    }
    #expect(await look(for: "crd_2", pages: 20) == "gone", "the talk went")
    await workspace.close()
  }

  /// What a screen asks for by itself goes nowhere before the host proved itself.
  @Test func aPictureIsNotAskedOfAnImpostor() async throws {
    let daemon = FakeDaemon()
    let data = Data("picture".utf8)
    await daemon.keep(data)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn {
      $0.impostor = true
      $0.cut()
    }
    try await eventually("it says so") { workspace.link == .notVerified }
    let before = await daemon.seen.count
    await #expect(throws: TransportError.hostSilent) { try await workspace.blob(sha256Hex(data)) }
    await #expect(throws: TransportError.hostSilent) {
      try await workspace.older(thread, before: nil)
    }
    #expect(await daemon.seen.count == before)
    #expect(await daemon.strayed == 0)
    // The count finds something when somebody asks without a look at the link.
    _ = try? await workspace.engine.daemon.get("/sync?after=0&epoch=1") as SyncPage
    #expect(await daemon.strayed == 1)
    await daemon.turn { $0.impostor = false }
    try await eventually("live again") { workspace.link.isLive }
    #expect(try await workspace.blob(sha256Hex(data)) == data)
    await workspace.close()
  }

  /// The first of two files, or of two versions of an unsent text, is still on its way when another program takes the
  /// place of the host. What waits behind it stays here, also when the real host's answer to it comes in late.
  @Test(arguments: [true, false])
  func whatWaitsGoesToNoImpostor(isDraft: Bool) async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    let held = isDraft ? "/state/unsent" : "/blobs"
    await daemon.turn { $0.holds = held }
    if isDraft {
      await workspace.ownerState.type(unsent("a secret"), in: thread)
    } else {
      let files = [
        try await workspace.attach(Data("one".utf8), name: "1.txt", mediaType: "text/plain"),
        try await workspace.attach(Data("two".utf8), name: "2.txt", mediaType: "text/plain"),
      ]
      try await workspace.send(files.map { .attachment($0) }, in: thread)
    }
    try await eventually("the first is on its way") {
      await daemon.seen.contains { $0.path.hasPrefix(held) }
    }
    if isDraft { await workspace.ownerState.type(unsent("another secret"), in: thread) }
    await daemon.turn {
      $0.impostor = true
      $0.cut()
    }
    try await eventually("it says so") { workspace.link == .notVerified }
    let (before, greetings) = await (daemon.seen.count, daemon.greetings)
    await daemon.letGo()
    try await eventually("it goes on asking") { await daemon.greetings > greetings + 20 }
    #expect(await daemon.seen.count == before)
    await daemon.turn { $0.impostor = false }
    try await eventually("then it goes") {
      let text = await daemon.state["unsent:\(thread)"].flatMap {
        Lenient.decode($0.value) as UnsentText?
      }
      return isDraft ? text?.text == "another secret" : await daemon.messages.count == 1
    }
    await workspace.close()
  }

  /// The run at work comes with the snapshot, so Stop is there when the app comes back after a long time.
  @Test func aRunGoesOnThroughASnapshot() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.pauseSync()
    await daemon.turn {
      $0.run("run_old", .succeeded, in: thread)
      $0.run("run_1", .running, in: thread)
      $0.oldest = $0.log.last!.seq + 1
    }
    await daemon.add(message: await botMessage("one more", daemon))
    await daemon.turn { $0.oldest = $0.log.last!.seq + 1 }
    await workspace.resumeSync()
    try await eventually("the run is here") {
      try await workspace.store.thread(thread).run?.isActive == true
    }
    try await workspace.cancel(run: "run_1", in: thread)
    try await eventually("it stops") {
      try await workspace.store.thread(thread).run?.state == .cancelled
    }
    await workspace.close()
  }

  /// The line of the ledger is kept as the daemon signed it, and a restored daemon gets the same one back.
  @Test func aDroppedDeviceStaysDroppedAfterARestore() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let other = try await Device(daemon, id: "dev_2")
    let key = try #require(try other.vault.signers(other.keys).approval).keyId
    try await daemon.drop("dev_2")
    try await eventually("kept") { try await workspace.store.ledger().count == 1 }
    let line = try #require(try await workspace.store.ledger().first)
    #expect(line.kind == .device && line.id == "dev_2" && line.refs == [key])
    #expect(verifySignature(try proofText(line), line.proof.sig, daemon.publicKey))
    await daemon.restore(for: "dev_1")
    try await eventually("told") { await daemon.ledgers == [[line]] }
    #expect(try await workspace.openLedger().isEmpty)
    // A Mac that lacks the key for it changes nothing, and the owner can read which it is until it is checked.
    await daemon.turn { $0.cannotCheck = ["dev_2"] }
    await daemon.restore(for: "dev_1")
    try await eventually("open") { try await workspace.openLedger() == [line] }
    await daemon.turn { $0.cannotCheck = [] }
    await daemon.restore(for: "dev_1")
    try await eventually("checked") { try await workspace.openLedger().isEmpty }
    await workspace.close()
  }

  @Test func aStreamThatNobodySignedIsNotRead() async throws {
    let daemon = FakeDaemon()
    await daemon.turn { $0.signsStream = false }
    let device = try await Device(daemon, id: "dev_1")
    await device.client.start()
    let workspace = try opened(device.client)
    try await eventually("it says so") { workspace.link == .notVerified }
  }

  @Test func eachStateOfTheLinkIsToldApart() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    await daemon.cut()
    try await eventually("no internet") { workspace.link == .noInternet }
    await daemon.turn { $0.unreachable = .hostSilent }
    try await eventually("silent") {
      if case .hostSilent(let last) = workspace.link { last > .distantPast } else { false }
    }
    await daemon.turn { $0.unreachable = nil }
    try await eventually("live again") { workspace.link == .live }
    await daemon.append(.systemPaused(PausedOrResumed(by: "cli")), in: nil)
    try await eventually("paused") { workspace.link == .paused }
  }

  /// Whether everything stands still was said by an event that the snapshot has passed.
  @Test(arguments: [true, false], [true, false])
  func aSnapshotTellsOfThePauseItPassed(isPaused: Bool, afterRestore: Bool) async throws {
    let daemon = FakeDaemon()
    await daemon.turn { $0.settings.isPaused = !isPaused }
    let workspace = try await Device(daemon, id: "dev_1").open()
    #expect(workspace.link == (isPaused ? .live : .paused), "as it was when this device came")
    await workspace.pauseSync()
    try await eventually("off") { !workspace.link.isLive }
    await daemon.turn {
      $0.settings.isPaused = isPaused
      let by = PausedOrResumed(by: "dev_2")
      $0.append(isPaused ? .systemPaused(by) : .systemResumed(by), in: nil)
      if afterRestore { $0.restore(for: "dev_1") }
      $0.oldest = $0.log.last!.seq + 1
    }
    await workspace.resumeSync()
    try await eventually("on") { workspace.link.isLive }
    #expect(workspace.link == (isPaused ? .paused : .live))
    await workspace.close()
  }

  @Test func onlyASignedRevocationWipes() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    device.notifier.show(.init(id: "crd_1", title: "", body: ""))
    await daemon.revoke(signed: false)
    try await eventually("the link stops") { !workspace.link.isLive }
    #expect(device.identities.load() != nil)
    await daemon.revoke()
    try await eventually("wiped") { device.client.wasRevoked }
    guard case .unpaired = device.client.phase else {
      Issue.record("still open")
      return
    }
    #expect(device.identities.load() == nil)
    #expect(throws: (any Error).self) { try device.vault.signers(device.keys) }
    #expect(device.notifier.delivered().isEmpty)
  }

  /// The notice of an answer stands under its talk, and a purge names the message or its run.
  @Test(arguments: ["message", "run"])
  func aForgottenAnswerLeavesTheLockScreen(named: String) async throws {
    let daemon = FakeDaemon()
    let other = "thr_01JZ0000000000000000000002"
    for id in [thread, other] { await daemon.add(thread: plainThread(id)) }
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    var said = await botMessage("forget me", daemon)
    said.runId = "run_1"
    await daemon.add(message: said)
    try await eventually("it is here") { try await workspace.texts().count == 1 }
    for id in [thread, other] { device.notifier.show(.init(id: id, title: "", body: "")) }
    func forget(_ ref: String, _ n: Int) async {
      let proof = Proof(keyId: "k", sig: "s")
      let purge = PurgeApplied(n: n, tombstoneId: "tmb_\(n)", refs: [ref], seqs: [], proof: proof)
      await daemon.append(.purgeApplied(purge), in: nil)
    }
    await forget(named == "run" ? "run_1" : said.id, 1)
    try await eventually("only its own went") { device.notifier.delivered() == [other] }
    // Nobody here knows where that one stood.
    await forget("msg_gone", 2)
    try await eventually("all went") { device.notifier.delivered().isEmpty }
    await workspace.close()
  }

  @Test func whatIsReadElsewhereNeedsNoNotice() async throws {
    let daemon = FakeDaemon()
    let other = "thr_01JZ0000000000000000000002"
    for id in [thread, other] { await daemon.add(thread: plainThread(id)) }
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let shown = [thread, other]
    for id in shown { device.notifier.show(.init(id: id, title: "", body: "")) }
    func mark(_ id: ThreadId, _ seq: Int) async {
      await daemon.store("read:\(id)", .object(["seq": .integer(Int64(seq))]), "dev_2")
    }
    /// Everything before this has been looked at.
    func passed(_ word: String) async throws {
      var said = await botMessage(word, daemon)
      said.threadId = other
      await daemon.add(message: said)
      try await eventually("\(word) is here") { try await workspace.texts(other).last == word }
    }
    var seqs: [Int] = []
    for word in ["first", "second"] {
      await daemon.add(message: await botMessage(word, daemon))
      seqs.append(try #require(await daemon.log.last?.seq))
    }
    await mark(thread, seqs[0])
    try await passed("one")
    #expect(device.notifier.delivered() == shown, "the second is not read")
    await mark(thread, seqs[1])
    try await eventually("read") { device.notifier.delivered() == [other] }

    // A run that failed without a word came after what was read.
    let last = try #require(await daemon.log.last?.seq)
    await daemon.run("run_1", .failed, in: other)
    await mark(other, last)
    try await eventually("marked") {
      await workspace.ownerState.get(.read(thread: other))?.rev == 1
    }
    try await passed("two")
    #expect(device.notifier.delivered() == [other])
    // Read on this phone itself.
    let end = try #require(await daemon.log.last?.seq)
    await workspace.ownerState.read(other, upTo: end)
    try await eventually("none is left") { device.notifier.delivered().isEmpty }
    await workspace.close()
  }

  @Test(arguments: [false, true])
  func whatWasReadOrForgottenMeanwhileLosesItsNotice(bySnapshot: Bool) async throws {
    let daemon = FakeDaemon()
    let (gone, read, unread) = (
      thread, "thr_01JZ0000000000000000000002", "thr_01JZ0000000000000000000003"
    )
    for id in [gone, read, unread] { await daemon.add(thread: plainThread(id)) }
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    var first: MessageId?
    for id in [gone, read, unread] {
      var said = await botMessage("words", daemon)
      said.threadId = id
      first = first ?? said.id
      await daemon.add(message: said)
      try await eventually("here") { try await workspace.texts(id).count == 1 }
      device.notifier.show(.init(id: id, title: "", body: ""))
    }
    let refs = [try #require(first)]
    await workspace.pauseSync()
    await daemon.turn {
      let proof = Proof(keyId: "k", sig: "s")
      $0.missed.append(MissedEntry(kind: .purge, id: "tmb_1", refs: refs, proof: proof, n: 1))
      $0.store("read:\(read)", .object(["seq": .integer(Int64($0.log.last!.seq))]), "dev_2")
      $0.append(
        .purgeApplied(
          PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: refs, seqs: [], proof: proof)), in: nil)
      if bySnapshot { $0.oldest = $0.log.last!.seq + 1 }
    }
    #expect(device.notifier.delivered().count == 3)
    await workspace.resumeSync()
    try await eventually("one is left") { device.notifier.delivered() == [unread] }
    await workspace.close()
  }

  /// The talk stays, but its notice can still say the words that went.
  @Test(arguments: [false, true])
  func whatLostWordsLosesItsNotice(bySnapshot: Bool) async throws {
    let daemon = FakeDaemon()
    let other = "thr_01JZ0000000000000000000002"
    for id in [thread, other] { await daemon.add(thread: plainThread(id)) }
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    for id in [thread, other, "crd_1"] {
      device.notifier.show(.init(id: id, title: "", body: ""))
    }
    await workspace.pauseSync()
    await daemon.turn {
      let (proof, lost) = (Proof(keyId: "k", sig: "s"), [thread, "crd_1", "vw_1"])
      $0.missed.append(
        MissedEntry(
          kind: .purge, id: "tmb_1", refs: [], proof: proof, n: 1, seqs: [], reworded: lost))
      $0.append(
        .purgeApplied(
          PurgeApplied(
            n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: lost, proof: proof)),
        in: nil)
      if bySnapshot { $0.oldest = $0.log.last!.seq + 1 }
    }
    await workspace.resumeSync()
    try await eventually("one is left") { device.notifier.delivered() == [other] }
    #expect(try await workspace.store.thread(thread).thread?.id == thread)
    await workspace.close()
  }

  /// The answer was made before the words went, and arrives after this device was told.
  @Test func aViewThatWasOnItsWayIsAskedForAgain() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let id = "vw_01JZ0000000000000000000001"
    let path = "/views/\(id)"
    let reads = { await daemon.seen.count { $0.method == "GET" && $0.path == path } }
    let titled = { @Sendable (title: String) in KitView(id: id, rev: 1, title: title, blocks: []) }
    // Set the hold before opening to prove that the initial GET /views can still finish.
    await daemon.turn {
      $0.show(titled("before"), card: "crd_1", in: thread)
      $0.holdsAnswer = path
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    let asked = Task { try await workspace.view(id, rev: nil, in: thread) }
    try await eventually("only the view answer waits") {
      guard await daemon.waiting == 1 else { return false }
      return try await workspace.store.keptViews() != nil
    }
    #expect(await reads() == 1)
    await daemon.turn {
      $0.show(titled("after"), card: "crd_1", in: thread)
      $0.append(
        .purgeApplied(
          PurgeApplied(
            n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: [id],
            proof: Proof(keyId: "k", sig: "s"))), in: nil)
    }
    try await eventually("told") { try await workspace.store.link().ledgerN == 1 }
    await daemon.letGo()
    #expect(try await asked.value.view.title == "after")
    #expect(await reads() == 2)
    #expect(try await workspace.store.view(id)?.view.title == "after")
    await workspace.close()
  }

  @Test func afterARestoreTheLedgerGoesFirst() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let purge = PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: ["msg_gone"], seqs: [], proof: Proof(keyId: "k", sig: "s"))
    await daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("kept") { try await workspace.store.ledger().count == 1 }
    // Its notice went before the ledger was kept. The app's own notice about unsent messages may be among them.
    #expect(device.notifier.state.withLock { $0.withdrawn.contains("msg_gone") })
    try await eventually("the vault is read") { workspace.secrets.content.isRead }
    // What the first connection still had on its way can come later than this.
    let before = await daemon.greetings
    await daemon.restore(for: "dev_1")
    try await eventually("live in the new epoch") {
      let epoch = try await workspace.store.link().epoch
      return epoch == 2 && workspace.link.isLive
    }
    let after = await daemon.seen.filter { $0.greeting > before }.map(\.path)
    let ledger = try #require(after.firstIndex(of: "/sync/ledger"))
    #expect(after[..<ledger].allSatisfy { $0.hasPrefix("/sync?") }, "\(after)")
    #expect(await daemon.ledgers.map { $0.map(\.id) } == [["tmb_1"]])
    #expect(try device.identities.identity()?.epoch == 2)
  }
}

extension SyncEngine {
  /// Does nothing else until a test lets it go.
  fileprivate func stand(until gate: DispatchSemaphore, _ begun: @Sendable () -> Void) {
    begun()
    gate.wait()
  }
}

@MainActor @Suite struct OwnerStateTests {
  @Test func twoDevicesLoseNoText() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let one = try await Device(daemon, id: "dev_1").open()
    let two = try await Device(daemon, id: "dev_2").open()
    await one.pauseSync()
    try await eventually("off") { !one.link.isLive }
    await one.ownerState.type(unsent("from one"), in: thread)
    await two.ownerState.type(unsent("from two"), in: thread)
    try await eventually("two is stored") { await daemon.state["unsent:\(thread)"] != nil }
    await one.resumeSync()
    try await eventually("the other text is offered") {
      try await one.store.composer(thread).other?.text == "from two"
    }
    #expect(try await one.store.composer(thread).text.text == "from one")
    #expect(try await two.store.composer(thread).text.text == "from two")
    await one.ownerState.settle(thread, useOther: false)
    try await eventually("one's choice reaches two") {
      try await two.store.composer(thread).text.text == "from one"
    }
    #expect(try await one.store.outbox().isEmpty)
  }

  /// Two texts stand against each other. One is sent, and the other stays: on the daemon, there and now in the field here.
  @Test func sendingOneTextNeverClearsTheOther() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let one = try await Device(daemon, id: "dev_1").open()
    let two = try await Device(daemon, id: "dev_2").open()
    await one.pauseSync()
    await one.ownerState.type(unsent("from one"), in: thread)
    await two.ownerState.type(unsent("from two"), in: thread)
    try await eventually("two is stored") { await daemon.state["unsent:\(thread)"] != nil }
    await one.resumeSync()
    try await eventually("both are here") {
      try await one.store.composer(thread).other?.text == "from two"
    }
    try await one.say("from one")
    try await eventually("it is sent") { try await two.texts() == ["from one"] }
    let kept = await daemon.state["unsent:\(thread)"]?.value
    #expect(kept.flatMap { Lenient.decode($0) as UnsentText? }?.text == "from two")
    #expect(try await two.store.composer(thread).text.text == "from two")
    let here = try await one.store.composer(thread)
    #expect(here.text.text == "from two" && here.other == nil)
  }

  /// What was picked stays on its device until it is sent. The other device sees the words, and what it writes takes
  /// no file away here.
  @Test func pickedFilesStayWithTheirDevice() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let one = try await Device(daemon, id: "dev_1").open()
    let two = try await Device(daemon, id: "dev_2").open()
    let file = try await one.attach(Data("notes".utf8), name: "a.txt", mediaType: "text/plain")
    await one.ownerState.type(
      UnsentText(text: "with a file", ranges: [], attachments: [file]), in: thread)
    try await eventually("the words are there") {
      try await two.store.composer(thread).text == unsent("with a file")
    }
    try await eventually("nothing is left to put") {
      try await !one.store.composer(thread).dirty
    }
    #expect(await daemon.uploads == 0)
    await two.ownerState.type(unsent("other words"), in: thread)
    try await eventually("they come in beside the file") {
      try await one.store.composer(thread).text
        == UnsentText(text: "other words", ranges: [], attachments: [file])
    }
    try await eventually("both have read the vault") {
      one.secrets.content.isRead && two.secrets.content.isRead
    }
    // The whole text is over the limit of a message, so it is not put.
    // What the apps read once they are live can still be on its way.
    let written = { await daemon.seen.count { $0.method != "GET" } }
    let before = await written()
    await one.ownerState.type(unsent(String(repeating: "a", count: 100_001)), in: thread)
    await one.ownerState.settle(thread, useOther: false)
    #expect(await written() == before)
  }

  @Test func aSentMessageClearsOnlyItsOwnRevision() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.ownerState.type(unsent("first"), in: thread)
    try await eventually("put") { try await !workspace.store.composer(thread).dirty }
    try await workspace.say("first")
    await workspace.ownerState.type(unsent("second"), in: thread)
    try await eventually("the newer text is put") {
      await daemon.state["unsent:\(thread)"].flatMap { Lenient.decode($0.value) as UnsentText? }?
        .text == "second"
    }
    #expect(try await workspace.store.composer(thread).text.text == "second")
  }

  private func words(_ daemon: FakeDaemon) async -> String? {
    await daemon.state["unsent:\(thread)"].flatMap { Lenient.decode($0.value) as UnsentText? }?.text
  }

  /// The line is slow. Send is done at the tap, and what is typed after it is another text.
  @Test func sendWaitsForNoDraft() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn { $0.holds = "/state/unsent" }
    await workspace.ownerState.type(unsent("first"), in: thread)
    try await eventually("the draft is on its way") {
      await daemon.seen.contains { $0.method == "PUT" }
    }
    let sent = Task { try await workspace.say("first") }
    try await eventually("the field is empty") {
      try await workspace.store.composer(thread).text.isEmpty
    }
    await workspace.ownerState.type(unsent("second"), in: thread)
    await daemon.letGo()
    try await sent.value
    try await eventually("sent") { try await workspace.texts() == ["first"] }
    try await eventually("the new text is put") { await words(daemon) == "second" }
    #expect(try await workspace.store.composer(thread).text.text == "second")
    await workspace.close()
  }

  /// A draft that lands after its message is taken away again, there and on the other device.
  @Test(arguments: [true, false])
  func whatWasSentComesBackNowhere(answerIsLost: Bool) async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let one = try await Device(daemon, id: "dev_1").open()
    let two = try await Device(daemon, id: "dev_2").open()
    await daemon.turn {
      $0.holds = "/state/unsent"
      if answerIsLost { $0.lostRoutes = ["/state/unsent:\(thread)": 1] }
    }
    await one.ownerState.type(unsent("sent"), in: thread)
    try await eventually("the draft is on its way") {
      await daemon.seen.contains { $0.method == "PUT" }
    }
    try await one.say("sent")
    try await eventually("the message is there") { await daemon.messages.count == 1 }
    await daemon.letGo()
    try await eventually("the draft came and went") {
      let rev = await daemon.state["unsent:\(thread)"]?.rev ?? 0
      let left = await words(daemon)
      return rev >= 2 && (left ?? "").isEmpty
    }
    for workspace in [one, two] {
      try await eventually("nothing in the field") {
        let composer = try await workspace.store.composer(thread)
        return composer.text.isEmpty && composer.other == nil && !composer.dirty
      }
    }
    #expect(await daemon.messages.count == 1)
    await one.close()
    await two.close()
  }

  /// The field was emptied, and the daemon holds a text that no stream told of. The refusal does not say who wrote it:
  /// what this device sent before stays away, and what the other one wrote comes in.
  ///
  /// An app that is just live puts what is unsent by itself, at a moment of its own. Whichever moment that is, the
  /// daemon has its text already, so it refuses what comes.
  @Test(arguments: ["dev_1", "dev_2"], [nil, 0, 1, 2])
  func aRefusalBringsOnlyTheOtherTextBack(writer: DeviceId, ownPutAfter: Int?) async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.turn { $0.keepsStateQuiet = true }
    let stored = try JSONDecoder().decode(
      JSONValue.self, from: JSONEncoder().encode(unsent("sent")))
    await daemon.store("unsent:\(thread)", stored, writer)
    let expected = writer == "dev_1" ? "" : "sent"
    for (number, text) in ["half", ""].enumerated() {
      if ownPutAfter == number { await workspace.ownerState.putUnsent(thread) }
      try await workspace.store.type(unsent(text), in: thread)
    }
    if ownPutAfter == 2 { await workspace.ownerState.putUnsent(thread) }
    await workspace.ownerState.putUnsent(thread)
    try await eventually("only the other text is back") {
      let composer = try await workspace.store.composer(thread)
      return composer.text.text == expected && composer.other == nil && !composer.dirty
    }
    #expect(await words(daemon) == expected)
    await workspace.close()
  }

  /// Another device was first, and meanwhile the owner changed the list once more here.
  @Test func aNewerValueOutlivesARefusal() async throws {
    let daemon = FakeDaemon()
    let one = try await Device(daemon, id: "dev_1").open()
    func pinned(_ bot: String) -> JSONValue { .object(["pinned": .array([.string(bot)])]) }
    await daemon.turn { $0.holds = "/state/roster" }
    let first = Task { await one.ownerState.put(.roster, pinned("sage")) }
    try await eventually("it is on its way") { await daemon.seen.contains { $0.method == "PUT" } }
    await one.ownerState.put(.roster, pinned("quill"))
    await daemon.store("roster", pinned("atlas"), "dev_2")
    await daemon.letGo()
    await first.value
    try await eventually("the last one counts") {
      await daemon.state["roster"]?.value == pinned("quill")
    }
    await one.close()
  }

  /// Two changes of the list wait for the engine at once. One request goes, with the last of them (SS-13).
  @Test func twoChangesAtOnceMakeOneRequest() async throws {
    let daemon = FakeDaemon()
    let one = try await Device(daemon, id: "dev_1").open()
    func pinned(_ bot: String) -> JSONValue { .object(["pinned": .array([.string(bot)])]) }
    await daemon.turn { $0.holds = "/state/roster" }
    let gate = DispatchSemaphore(value: 0)
    let isBusy = Mutex(false)
    let busy = Task { await one.engine.stand(until: gate) { isBusy.withLock { $0 = true } } }
    try await eventually("the engine stands") { isBusy.withLock { $0 } }
    var puts: [Task<Void, Never>] = []
    for bot in ["sage", "quill"] {
      puts.append(Task { await one.ownerState.put(.roster, pinned(bot)) })
      try await eventually("it waits for the engine") {
        await one.ownerState.waiting[.roster] == pinned(bot)
      }
    }
    gate.signal()
    await busy.value
    try await eventually("one is on its way") { await daemon.seen.contains { $0.method == "PUT" } }
    await daemon.letGo()
    for put in puts { await put.value }
    #expect(await daemon.seen.count { $0.method == "PUT" } == 1)
    #expect(await daemon.state["roster"]?.value == pinned("quill"))
    await one.close()
  }

  @Test func aReadMarkNeverGoesBack() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    for n in 0..<9 { await daemon.add(message: await botMessage("old \(n)", daemon)) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    let mark = { await workspace.ownerState.get(.read(thread: thread))?.value }
    await workspace.ownerState.read(thread, upTo: 9)
    // The app, which is just live, can have taken it along, and then nothing here waited for the answer.
    try await eventually("it is kept") { await mark() == .object(["seq": .integer(9)]) }
    await workspace.ownerState.read(thread, upTo: 4)
    let puts = await daemon.seen.filter { $0.method == "PUT" }
    #expect(puts.count == 1)
    #expect(await mark() == .object(["seq": .integer(9)]))
  }

  @Test func aLostRosterChangeIsTold() async throws {
    let daemon = FakeDaemon()
    let one = try await Device(daemon, id: "dev_1").open()
    await one.pauseSync()
    await daemon.store("roster", .object(["pinned": .array([.string("sage")])]), "dev_2")
    await one.resumeSync()
    try await eventually("read again") { await one.ownerState.get(.roster)?.rev == 1 }
    await daemon.turn {
      $0.refusals["/state/roster"] = ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: ["rev": .integer(7), "value": .object(["pinned": .array([])])])
    }
    var lost = await one.ownerState.lost.makeAsyncIterator()
    await one.ownerState.put(.roster, .object([:]))
    #expect(await lost.next() == .roster)
    #expect(await one.ownerState.get(.roster)?.rev == 7)
  }
}

extension SyncEngine {
  func opens(within time: Duration) { opensWithin = time }
}

func botMessage(
  _ text: String, _ daemon: FakeDaemon, in talk: ThreadId = thread
) async -> MessageRecord {
  MessageRecord(
    id: await daemon.id("msg"), threadId: talk, role: .bot, source: .bot,
    blocks: [.text(TextBlock(text: text))], origin: .agent, createdAt: Date().millis)
}

@MainActor @Suite struct LiveWords {
  @Test func deltasFlowAndEndWithTheMessage() async throws {
    let live = LiveTexts(frame: .milliseconds(1))
    let text = String(repeating: "Some words. ", count: 40)
    live.add(MessageDelta(messageId: "msg_1", blockIndex: 0, text: text), thread: thread)
    let view = try #require(live.byThread[thread])
    #expect(view.shown.count < text.count)
    try await eventually("all is shown") { view.shown == text }
    live.end(thread, message: "msg_0")
    #expect(live.byThread[thread] != nil)
    live.end(thread, message: "msg_1")
    #expect(live.byThread[thread] == nil)
  }

  /// Only what is whole and clean is there to be read aloud, and it is there before it is drawn.
  @Test func whatHasAGapOrASecretIsNotOfferedToBeRead() throws {
    let live = LiveTexts(frame: .seconds(60))
    func add(_ text: String, _ from: Int?, of id: String = "msg_1", block: Int = 0) {
      live.add(
        MessageDelta(messageId: id, blockIndex: block, text: text, cleanFrom: from), thread: thread)
    }
    add("Größe 👩‍🚀. ", 0)
    add("Two.", "Größe 👩‍🚀. ".utf16.count)
    let view = try #require(live.byThread[thread])
    #expect(view.clean == [0: "Größe 👩‍🚀. Two."] && live.steps == 2)
    add("The key is", 0, block: 1)
    add(" hidden", nil, block: 1)
    #expect(view.clean.keys.sorted() == [0])
    // It joined in the middle, or a piece was dropped on the way.
    add("at noon.", 9, of: "msg_2")
    #expect(live.byThread[thread]?.clean.isEmpty == true)
    // An older daemon says nothing about it.
    add("At noon.", nil, of: "msg_3")
    #expect(live.byThread[thread]?.clean.isEmpty == true)
    live.add(
      MessageDelta(messageId: "msg_3", blockIndex: 0, text: "", restart: true), thread: thread)
    #expect(live.restarts[thread] == 1)
  }

  /// The daemon cannot say yet of a piece that it stays. Once it can, its word holds for all that came until then.
  @Test func whatWasOpenIsOfferedOnceItIsSettled() throws {
    let live = LiveTexts(frame: .seconds(60))
    func add(_ text: String, _ from: Int?, of id: String = "msg_1") {
      live.add(
        MessageDelta(messageId: id, blockIndex: 0, text: text, cleanFrom: from), thread: thread)
    }
    add("Listen. ", 0)
    #expect(live.byThread[thread]?.clean == [0: "Listen. "])
    add("The heron sleeps.", nil)
    #expect(live.byThread[thread]?.clean.isEmpty == true)
    add(" Over the lake.", "Listen. The heron sleeps.".utf16.count)
    #expect(live.byThread[thread]?.clean == [0: "Listen. The heron sleeps. Over the lake."])
    // Whoever has missed a piece never has the length that is named, so nothing with a gap comes back.
    add("Two.", 5, of: "msg_2")
    add(" Three.", 9, of: "msg_2")
    #expect(live.byThread[thread]?.clean.isEmpty == true)
  }

  @Test func wordsThatDoNotCountGoAtOnce() async throws {
    let live = LiveTexts(frame: .milliseconds(1))
    let taken = MessageDelta(messageId: "msg_1", blockIndex: 0, text: "", restart: true)
    live.add(
      MessageDelta(messageId: "msg_1", blockIndex: 0, text: "I would rather not."), thread: thread)
    // Of another message it takes nothing.
    live.add(
      MessageDelta(messageId: "msg_0", blockIndex: 0, text: "", restart: true), thread: thread)
    #expect(live.byThread[thread] != nil)
    live.add(taken, thread: thread)
    #expect(live.byThread[thread] == nil)
    // The next model writes under the same id, and nothing of the first stands before its words.
    live.add(MessageDelta(messageId: "msg_1", blockIndex: 0, text: "One star."), thread: thread)
    let view = try #require(live.byThread[thread])
    try await eventually("all is shown") { view.shown == "One star." }
    // Nothing is left to be taken back while a card waits.
    live.add(taken, thread: thread)
    live.add(taken, thread: thread)
    #expect(live.byThread[thread] == nil)
  }
}

struct Seeded: RandomNumberGenerator {
  var state: UInt64
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
}
