import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

@MainActor @Suite(.serialized) struct SyncProperty {
  /// Random cuts, lost answers and old frames. The mirror ends as the daemon's log, once each and in order.
  @Test(arguments: [1, 2, 3] as [UInt64])
  func cutsLoseAndDoubleNothing(seed: UInt64) async throws {
    var random = Seeded(state: seed)
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let cuts = 200
    for n in 0..<cuts {
      switch Int.random(in: 0..<3, using: &random) {
      case 0: try await workspace.say("mine \(n)")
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
    let mine = try await workspace.texts().filter { $0.hasPrefix("mine") }
    #expect(Set(mine).count == mine.count)
    await workspace.close()
  }

  private func botMessage(_ text: String, _ daemon: FakeDaemon) async -> MessageRecord {
    MessageRecord(
      id: await daemon.id("msg"), threadId: thread, role: .bot, source: .bot,
      blocks: [.text(TextBlock(text: text))], origin: .agent, createdAt: Date().millis)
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
    guard case .open(let workspace) = device.client.phase else { return }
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

  @Test func aStreamThatNobodySignedIsNotRead() async throws {
    let daemon = FakeDaemon()
    await daemon.turn { $0.signsStream = false }
    let device = try await Device(daemon, id: "dev_1")
    await device.client.start()
    guard case .open(let workspace) = device.client.phase else { return }
    try await eventually("it says so") { workspace.link == .notVerified }
  }

  @Test func eachStateOfTheLinkIsToldApart() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .offNetwork }
    await daemon.cut()
    try await eventually("off the network") { workspace.link == .offNetwork }
    await daemon.turn { $0.unreachable = .hostSilent }
    try await eventually("silent") {
      if case .hostSilent(let last) = workspace.link { last > .distantPast } else { false }
    }
    await daemon.turn { $0.unreachable = nil }
    try await eventually("live again") { workspace.link == .live }
    await daemon.append(.systemPaused(PausedOrResumed(by: "cli")), in: nil)
    try await eventually("paused") { workspace.link == .paused }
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

  @Test func afterARestoreTheLedgerGoesFirst() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let purge = PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: ["msg_gone"], seqs: [], proof: Proof(keyId: "k", sig: "s"))
    await daemon.append(.purgeApplied(purge), in: nil)
    try await eventually("kept") { try await workspace.store.ledger().count == 1 }
    #expect(device.notifier.state.withLock { $0.withdrawn } == ["msg_gone"])
    let before = await daemon.seen.count
    await daemon.restore(for: "dev_1")
    try await eventually("live in the new epoch") {
      let epoch = try await workspace.store.link().epoch
      return epoch == 2 && workspace.link.isLive
    }
    let after = await daemon.seen.dropFirst(before).map(\.path)
    let ledger = try #require(after.firstIndex(of: "/sync/ledger"))
    #expect(after[..<ledger].allSatisfy { $0.hasPrefix("/sync?") })
    #expect(await daemon.ledgers.map { $0.map(\.id) } == [["tmb_1"]])
    #expect(try device.identities.identity()?.epoch == 2)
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

  @Test func aReadMarkNeverGoesBack() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.ownerState.read(thread, upTo: 9)
    await workspace.ownerState.read(thread, upTo: 4)
    let puts = await daemon.seen.filter { $0.method == "PUT" }
    #expect(puts.count == 1)
    #expect(
      await workspace.ownerState.get(.read(thread: thread))?.value == .object(["seq": .integer(9)]))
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
