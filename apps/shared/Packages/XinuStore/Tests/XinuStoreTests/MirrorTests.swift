import Foundation
import GRDB
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// They wait for the next word of the store, and one that never comes may not hold up all other tests.
@Suite(.timeLimit(.minutes(2))) struct MirrorTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  @Test func appliesEachEventOnceAndInOrder() async throws {
    try await store.apply([said(1, "a"), said(2, "b")])
    try await store.apply([said(1, "changed"), said(2, "changed"), said(3, "c")])
    let content = try await store.thread(thread)
    #expect(content.messages.map(\.blocks) == ["a", "b", "c"].map { [.text(TextBlock(text: $0))] })
    #expect(try await store.link().lastSeq == 3)
  }

  @Test func aHoleChangesNothing() async throws {
    await #expect(throws: StoreError.hole(expected: 2, got: 3)) {
      try await store.apply([said(1), said(3)])
    }
    #expect(try await store.link().lastSeq == 0)
    #expect(try await store.thread(thread).messages.isEmpty)
  }

  @Test func purgeGenerationAdvancesOnceWithItsCursor() async throws {
    let purge = XinuProtocol.PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: [], seqs: [])
    let line = event(1, .purgeApplied(purge), in: nil)
    let before = try await store.link().purgeGeneration
    await #expect(throws: StoreError.hole(expected: 2, got: 3)) {
      try await store.apply([line, said(3)])
    }
    #expect(try await store.link().purgeGeneration == before)
    try await store.apply([line])
    try await store.apply([line])
    #expect(try await store.link().purgeGeneration == before + 1)
  }

  @Test func anUnknownEventIsKeptAndSkipped() async throws {
    try await store.apply([event(1, .unknown("later.thing", .object(["a": .integer(1)]))), said(2)])
    #expect(try await store.link().lastSeq == 2)
    #expect(try await store.everyText().contains("later.thing"))
  }

  @Test func theDaemonsCopyReplacesTheOneThatWaited() async throws {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: .message, route: "POST /threads/\(thread)/messages", threadId: thread),
      id: id, at: 1)
    #expect(try await store.thread(thread).outbox.count == 1)
    let mine = message(5, "Hi", role: .owner, op: id.uuidString.lowercased())
    try await store.apply([event(1, .messageCreated(MessageCreated(message: mine)))])
    #expect(try await store.thread(thread).outbox.isEmpty)
    #expect(try await store.thread(thread).messages == [mine])
  }

  @Test func blocksBuildAMessageBeforeItsRecordComes() async throws {
    let id = ulid("msg", 7)
    let block = MessageBlockDone(
      messageId: id, blockIndex: 1, block: .text(TextBlock(text: "second")))
    try await store.apply([event(1, .messageBlock(block))])
    let blocks = try await store.thread(thread).messages.first?.blocks
    #expect(blocks == [.text(TextBlock(text: "")), .text(TextBlock(text: "second"))])
  }

  /// A chip follows its item: it comes with "Save this", gets another name, and goes with the item. Older pages of the
  /// talk tell the same story backwards.
  @Test(arguments: [false, true]) func aChipFollowsItsItem(isHistory: Bool) async throws {
    let id = ulid("msg", 1)
    func text(_ text: String) -> MessageBlockDone {
      MessageBlockDone(messageId: id, blockIndex: 0, block: .text(TextBlock(text: text)))
    }
    let note = VaultChip(item: "itm_1", kind: .note, title: "Note", hint: VaultHint())
    let saved = VaultSaved(chip: note, version: 1, how: .new, messageId: id)
    let events = [
      said(1, "the blue pot"), event(2, .messageBlock(text("[vault: Note]"))),
      event(3, .vaultSaved(saved)),
    ]
    if isHistory {
      try await store.replace(with: snapshot(seq: 9))
      try await store.backfill(Array(events[1...]), of: thread)
      try await store.backfill([events[0]], of: thread)
    } else {
      try await store.apply(events)
    }
    let first = try #require(try await store.thread(thread).messages.first)
    #expect(first.blocks == [.text(TextBlock(text: "[vault: Note]"))])
    #expect(first.chips == [note])

    let next = isHistory ? 10 : 4
    let named = VaultChip(item: "itm_1", kind: .note, title: "Garden", hint: VaultHint())
    try await store.apply([
      event(next, .vaultChanged(VaultChanged(chip: named, version: 1)), in: nil)
    ])
    #expect(try await store.thread(thread).messages.first?.chips == [named])
    try await store.apply([
      event(next + 1, .messageBlock(text("[vault: removed]"))),
      event(next + 2, .vaultRemoved(VaultRemoved(item: "itm_1", why: .forgotten)), in: nil),
    ])
    #expect(try await store.thread(thread).messages.first?.chips == [])
  }

  /// What is on its way here counts only for an item that is still in the vault, and a newer form of it only where the
  /// owner still wants one here.
  @Test func nothingIsKeptOfWhatIsGone() async throws {
    let item = VaultItem(
      id: "itm_1", space: "personal", kind: .login, title: "Shop", hint: VaultHint(), fields: [],
      places: [], everyBot: true, bots: [], version: 1, choice: .ask, count: 0,
      isProvisional: false, uses: 0, createdAt: 1, updatedAt: 1)
    let sealed = VaultEnvelopeAnswer(
      envelope: VaultEnvelope(
        installation: "one", item: item.id, version: 1, space: "personal", kind: .login,
        title: "Shop", fields: [], sealed: "made up"), ownerPub: "made up", ownerWrap: "made up")
    #expect(try await !store.keepOffline(sealed))
    try await store.replaceVault(VaultItemsAnswer(items: [item], setUp: true, opens: true))
    #expect(try await !store.keepOffline(sealed, ifStillKept: true))
    #expect(try await store.keepOffline(sealed))
    #expect(try await store.keepOffline(sealed, ifStillKept: true))
    #expect(try await store.vault().kept == [item.id])

    try await store.apply([
      event(1, .vaultRemoved(VaultRemoved(item: item.id, why: .forgotten)), in: nil)
    ])
    #expect(try await !store.keepOffline(sealed))
    #expect(try await store.vault().kept.isEmpty)
    // This device opens nothing any more.
    try await store.replaceVault(
      VaultItemsAnswer(items: [item], setUp: true, closed: true, opens: false))
    #expect(try await !store.keepOffline(sealed))
    #expect(try await store.vault().isClosed)
  }

  /// A device asks to open the vault, or is let in: every other one reads the list again.
  @Test func whoOpensTheVaultIsNews() async throws {
    let before = try await store.vault().changes
    try await store.apply([event(1, .vaultOpeners(VaultOpeners(change: .asked)), in: nil)])
    #expect(try await store.vault().changes == before + 1)
  }

  /// The log of the Mac names tasks and acts by their ids. What they were stands on this device, as far as it has them.
  @Test func aTaskAndAnActAreKnownByTheirIds() async throws {
    let approval = CardRecord.Body.approval(
      ApprovalCard(
        actionId: "act_1", summary: "", target: [:], account: nil, machine: "mac", payload: "",
        digestInput: "", expiresAt: 1, epoch: 1, policyVersion: 1, rule: "", floor: false,
        taintSource: nil, disclosure: nil, earlier: [], choices: [.once], grant: nil, covers: []))
    let asked = CardRecord(
      id: ulid("crd", 1), threadId: thread, state: .resolved, createdBy: .engine, body: approval)
    try await store.replace(
      with: snapshot(
        cards: [asked],
        runs: [
          SnapshotRun(
            threadId: thread, startedAt: 1, run: RunStateChanged(runId: "run_1", state: .running))
        ]))
    let known = try await store.doing(runs: ["run_1", "run_9"], actions: ["act_1", "act_9"])
    #expect(known.bots == ["run_1": "sage"])
    #expect(known.cards.mapValues(\.id) == ["act_1": ulid("crd", 1)])
    let none = try await store.doing(runs: [], actions: [])
    #expect(none.bots.isEmpty && none.cards.isEmpty)
  }

  @Test func aRunThatGoesOnSurvivesASnapshot() async throws {
    try await store.apply([
      event(1, .runState(RunStateChanged(runId: "run_1", state: .running)))
    ])
    let runs = [
      SnapshotRun(
        threadId: thread, startedAt: 1,
        run: RunStateChanged(runId: "run_1", state: .needsOwner, needs: .approval)),
      SnapshotRun(
        threadId: otherThread, startedAt: 2, run: RunStateChanged(runId: "run_2", state: .queued)),
    ]
    try await store.replace(with: snapshot(seq: 90, runs: runs))
    let run = try #require(try await store.thread(thread).run)
    #expect(run.id == "run_1" && run.isActive && run.needs == .approval && run.startedAt == 1)
    try await store.apply([
      event(91, .runState(RunStateChanged(runId: "run_1", state: .succeeded)))
    ])
    #expect(try await store.thread(thread).run?.isActive == false)
    #expect(try await store.thread(otherThread).run?.id == "run_2")
  }

  @Test func aSnapshotSaysWhetherAllIsPaused() async throws {
    try await store.replace(with: snapshot(seq: 5, paused: true))
    #expect(try await store.link().paused)
    try await store.replace(with: snapshot(seq: 6))
    #expect(try await store.link().paused, "a daemon that does not say it changes nothing")
    try await store.replace(with: snapshot(seq: 7, paused: false))
    #expect(try await store.link().paused == false)
  }

  @Test func eachPageOfHistoryMovesOn() async throws {
    try await store.replace(with: snapshot(seq: 300))
    #expect(try await store.firstSeq(of: thread) == nil)
    try await store.backfill([said(201), said(202)], of: thread)
    #expect(try await store.firstSeq(of: thread) == 201)
    // A page without a message moves on too.
    let note = event(150, .runState(RunStateChanged(runId: "run_1", state: .running)))
    try await store.backfill([note], of: thread)
    #expect(try await store.firstSeq(of: thread) == 150)
    try await store.apply([said(301)])
    #expect(try await store.firstSeq(of: thread) == 150)
    try await store.replace(with: snapshot(seq: 400))
    #expect(try await store.firstSeq(of: thread) == nil)
  }

  @Test func aCardFromHistoryHasTheStateItEndedIn() async throws {
    func card(_ state: CardState) -> CardChanged {
      CardChanged(
        card: CardRecord(
          id: ulid("crd", 1), threadId: thread, state: state, createdBy: .engine,
          body: .text(TextCard(markdown: "Hi"))))
    }
    try await store.replace(with: snapshot(seq: 300))
    let page = [event(20, .cardCreated(card(.open))), event(21, .cardUpdated(card(.resolved)))]
    try await store.backfill(page, of: thread)
    #expect(try await store.thread(thread).cards.map(\.state) == [.resolved])
  }

  /// While the bot works, a page of history holds events that the log did not bring yet. It brings them after it.
  @Test func anEventThatComesByBothWaysStopsNothing() async throws {
    let start = RunStateChanged(runId: "run_1", state: .running)
    let step = StepProgress(runId: "run_1", tool: "web", summary: "Reads")
    try await store.replace(with: snapshot(seq: 2, messages: [message(1, "one")]))
    let news = [event(3, .runState(start)), event(4, .stepProgress(step)), said(5)]
    try await store.backfill([said(1), event(2, .runState(start))] + news, of: thread)
    #expect(try await store.thread(thread).messages.count == 1)
    #expect(try await store.apply(news) == 5)
    let content = try await store.thread(thread)
    #expect(content.messages.count == 2 && content.run?.progress == "Reads")
    #expect(try await store.firstSeq(of: thread) == 1)
  }

  /// Stop means the run at work, also when a newer one waits behind it.
  @Test(arguments: [RunState.running, .needsOwner])
  func theRunAtWorkComesBeforeTheOneThatWaits(state: RunState) async throws {
    func run(_ seq: Int, _ id: RunId, _ state: RunState) -> EventFrame {
      event(seq, .runState(RunStateChanged(runId: id, state: state)))
    }
    try await store.replace(with: snapshot(seq: 1))
    try await store.apply([run(2, "run_1", state), run(3, "run_2", .queued)])
    #expect(try await store.thread(thread).run?.id == "run_1")
    try await store.apply([run(4, "run_1", .succeeded)])
    #expect(try await store.thread(thread).run?.id == "run_2")
  }

  /// A type that this version does not know can still say something about a message, live and from history.
  @Test func anEventOfAskedTypeComesWithTheThread() async throws {
    func kept(_ seq: Int) -> EventFrame {
      let about: JSONValue = .object(["messageId": .string(ulid("msg", 2))])
      return event(seq, .unknown("sample.kept", about))
    }
    try await store.replace(with: snapshot())
    _ = try await store.apply([kept(1), said(2)])
    try await store.backfill([kept(-1)], of: thread)
    var shown = store.observeThread(thread, limit: 5, notes: ["sample.kept"]).makeAsyncIterator()
    #expect(await shown.next()?.notes.map(\.seq) == [-1, 1])
    var plain = store.observeThread(thread, limit: 5).makeAsyncIterator()
    #expect(await plain.next()?.notes.isEmpty == true)
  }

  /// An act that is done names the message that ordered it. When that message is purged the act stays, and names none.
  @Test func anActKeepsItsOrderWhenTheMessageIsGone() async throws {
    let id = ulid("msg", 1)
    func act(_ seq: Int, _ state: ActionState) -> EventFrame {
      let by = OrderedBy(messageId: id, text: "You ordered this")
      return event(
        seq, .actionState(ActionStateChanged(actionId: "act_1", state: state, ordered: by)))
    }
    try await store.apply([said(1), act(2, .dispatched)])
    #expect(try await store.thread(thread).orders.isEmpty, "it is not done yet")
    try await store.apply([act(3, .confirmed), said(4)])
    let order = try #require(try await store.thread(thread).orders.first)
    #expect(order.message?.id == id && order.back == 2 && order.at == 3)
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [id], seqs: [1], proof: proof)
    try await store.apply([event(5, .purgeApplied(purge), in: nil)])
    let after = try await store.thread(thread).orders
    #expect(after.map(\.text) == ["You ordered this"] && after.first?.message == nil)
    #expect(try await store.messagesBack(to: id, in: thread) == 0)
  }

  /// Every part of long work comes with its thread, and a wait says until when.
  @Test func thePartsOfLongWorkComeWithTheThread() async throws {
    func part(_ seq: Int, _ number: Int) -> EventFrame {
      event(
        seq,
        .runLeg(
          RunLeg(
            runId: "run_1", leg: number, line: "Part \(number)", task: "Sort", spentMicro: 1,
            limitMicro: 5, startedAt: 1)))
    }
    try await store.replace(with: snapshot())
    let waits = RunStateChanged(
      runId: "run_1", state: .needsOwner, reason: "provider", needs: .limit, until: 99)
    _ = try await store.apply([part(1, 2), event(2, .runState(waits))])
    try await store.backfill([part(-1, 1)], of: thread)
    let content = try await store.thread(thread)
    #expect(content.legs.map(\.seq) == [-1, 1])
    #expect(content.run?.until == 99)
    let goesOn = RunStateChanged(runId: "run_1", state: .running)
    _ = try await store.apply([event(3, .runState(goesOn))])
    #expect(try await store.thread(thread).run?.until == nil)
  }

  /// What long work wrote down for itself is no news in the list, and keeps no notice of what was read.
  @Test func aCheckpointIsNoNewMessage() async throws {
    let read = OwnerStateEntry(
      key: "read:\(thread)", rev: 1, stateSeq: 1, deviceId: "dev_2", at: 1,
      value: .object(["seq": .integer(1)]))
    try await store.replace(with: snapshot(state: [read]))
    _ = try await store.apply([said(1)])
    var lists = store.observeRoster().makeAsyncIterator()
    let before = try #require(await lists.next()?.threads.first { $0.id == thread })
    let note = MessageRecord(
      id: ulid("msg", 9), threadId: thread, role: .system, source: .system,
      blocks: [.text(TextBlock(text: "Done so far: all", checkpoint: true))], origin: .system,
      createdAt: 9)
    _ = try await store.apply([event(2, .messageCreated(MessageCreated(message: note)))])
    #expect(try await store.thread(thread).messages.last?.id == note.id)
    var after = store.observeRoster().makeAsyncIterator()
    let now = try #require(await after.next()?.threads.first { $0.id == thread })
    #expect(now.last?.id == before.last?.id)
    #expect(!before.unread && !now.unread)
    #expect(try await store.read(among: [thread]) == [thread])
  }

  /// A long thread brings the notes of its page only.
  @Test func notesComeWithTheirMessages() async throws {
    try await store.replace(with: snapshot())
    let events = (1...20).flatMap { n in
      [
        said(2 * n - 1),
        event(
          2 * n, .unknown("sample.kept", .object(["messageId": .string(ulid("msg", 2 * n - 1))]))),
      ]
    }
    _ = try await store.apply(events)
    var page = store.observeThread(thread, limit: 3, notes: ["sample.kept"]).makeAsyncIterator()
    #expect(await page.next()?.notes.map(\.seq) == [36, 38, 40])
  }

  @Test func aCardIsFollowedToItsEnd() async throws {
    let open = CardRecord(
      id: "crd_1", threadId: thread, state: .open, createdBy: .bot,
      body: .text(TextCard(markdown: "Hi")))
    try await store.replace(with: snapshot(cards: [open]))
    var states = store.observeCard("crd_1").makeAsyncIterator()
    #expect(await states.next()??.state == .open)
    try await store.replace(with: snapshot())
    #expect(await states.next() == .some(nil))
  }

  @Test func onlyAMirrorReplacementBreaksTheHistoryOfAProposal() async throws {
    let open = CardRecord(
      id: "crd_1", threadId: thread, state: .open, createdBy: .bot,
      body: .text(TextCard(markdown: "Hi")))
    try await store.replace(with: snapshot(cards: [open]))
    var updates = store.observeSigningCard(open.id, proposal: "act_1").makeAsyncIterator()
    let first = try #require(await updates.next())
    // Removing a kept view also changes the view generation, but leaves this proposal alone.
    try await store.apply([event(1, .viewKept(ViewKept(viewId: ulid("vw", 1), view: nil)))])
    #expect(try await store.signingCard(open.id, proposal: "act_1") == first)

    try await store.replace(with: snapshot(seq: 1, cards: [open]))
    let next = try #require(await updates.next())
    #expect(next.card == first.card && !next.superseded)
    #expect(next.snapshotGeneration != first.snapshotGeneration)
    #expect(try await store.signingCard(open.id, proposal: "act_1") == next)
  }

  /// On reopening an empty mirror the first read cannot say that a saved row is gone.
  @Test(arguments: [false, true]) func aTalkIsKnownOnceItsSnapshotArrives(stillHere: Bool)
    async throws
  {
    let fresh = try Store(.memory, of: "one")
    var pages = fresh.observeThread(thread, limit: 60).makeAsyncIterator()
    let first = try #require(await pages.next())
    #expect(!first.isKnown && first.messages.isEmpty)
    let words = stillHere ? [message(1, "one")] : []
    try await fresh.replace(
      with: snapshot(threads: stillHere ? [threadRecord()] : [], messages: words))
    let next = try #require(await pages.next())
    #expect(next.isKnown && next.messages == words)
    #expect((next.thread != nil) == stillHere)
    try fresh.close()
  }

  @Test func aThreadLoadsOnlyWhatItsPageShows() async throws {
    func draft(_ n: Int, in thread: ThreadId) -> [EventFrame.Payload] {
      let id = ulid("crd", n)
      let card = CardRecord(
        id: id, threadId: thread, state: .open, createdBy: .engine,
        body: .text(TextCard(markdown: "Hi")))
      return [
        .messageCreated(MessageCreated(message: message(n, "\(n)", in: thread))),
        .cardCreated(CardChanged(card: card)),
        .draftChanged(
          DraftChanged(
            draftId: "drf_\(n)", cardId: id, rev: 1, state: .open, actionId: "act_\(n)", editedAt: n
          )),
        .actionState(ActionStateChanged(actionId: "act_\(n)", state: .confirmed)),
      ]
    }
    let all = (1...6).flatMap { draft($0, in: thread) } + draft(7, in: otherThread)
    try await store.apply(all.enumerated().map { event($0 + 1, $1) })
    let page = try await store.thread(thread, limit: 2)
    #expect(page.cards.map(\.id) == [ulid("crd", 5), ulid("crd", 6)])
    #expect(page.drafts.map(\.draftId).sorted() == ["drf_5", "drf_6"])
    #expect(page.actions == ["act_5": .confirmed, "act_6": .confirmed])
    // One that is opened comes along with all that belongs to it, however old it is.
    var opened = store.observeThread(thread, limit: 2, card: ulid("crd", 1)).makeAsyncIterator()
    let old = try #require(await opened.next())
    #expect(old.messages == page.messages)
    #expect(old.cards.map(\.id) == [ulid("crd", 1), ulid("crd", 5), ulid("crd", 6)])
    #expect(old.drafts.map(\.draftId).sorted() == ["drf_1", "drf_5", "drf_6"])
    #expect(old.actions["act_1"] == .confirmed)
  }

  /// Ten thousand messages. A page, a new message and the list of the bots cost what they cost with a short thread. That
  /// is counted and not timed, for a time says more of the machine than of the thread.
  @Test func aLongThreadOpensAndChangesQuickly() async throws {
    let words = String(repeating: "A talk that went on for a long time. ", count: 8)
    try await store.apply((1...10_000).map { said($0, "\($0) \(words)") })
    let steps = try await store.countSteps()
    try await store.apply([said(10_001)])
    #expect(steps.take() < 5_000)

    var roster = store.observeRoster().makeAsyncIterator()
    #expect(await roster.next()?.threads.first?.unread == true)
    #expect(steps.take() < 5_000)

    let cache = ThreadCache()
    var pages = store.observeThread(thread, limit: 60, cache: cache).makeAsyncIterator()
    let first = try #require(await pages.next())
    #expect(steps.take() < 5_000)
    #expect(first.messages.count == 60 && first.more)
    #expect(cache.decodes.withLock { $0 } == 62)

    // All of it is open, and one more message comes.
    var all = store.observeThread(thread, limit: 20_000, cache: cache).makeAsyncIterator()
    #expect(await all.next()?.messages.count == 10_001)
    let whole = steps.take()
    #expect(whole > 10_000)
    let known = cache.decodes.withLock { $0 }
    #expect(known == 10_002)
    try await store.apply([said(10_002)])
    var latest = await all.next()
    while let page = latest, page.messages.count < 10_002 { latest = await all.next() }
    // The whole thread is read once more, and beside it a page and a message.
    #expect(steps.take() < whole + 10_000)
    #expect(cache.decodes.withLock { $0 } == known + 1)
  }

  /// The order stays linked even when its message is thousands of rows above the page.
  @Test func anOldOrderKeepsTheLastPageBounded() async throws {
    let first = message(1, "First", role: .owner)
    let by = OrderedBy(messageId: first.id, text: "Ordered")
    let act = ActionStateChanged(actionId: ulid("act", 2), state: .confirmed, ordered: by)
    try await store.apply([
      event(1, .messageCreated(MessageCreated(message: first))), event(2, .actionState(act)),
    ])
    try await store.apply((3...10_001).map { said($0) })
    let link = try await store.link()
    let steps = try await store.countSteps()
    let page = try await store.thread(thread, limit: 60)
    #expect(steps.take() < 5_000)
    #expect(page.more && page.messages.count == 60)
    #expect(page.orders.compactMap(\.message) == [first])
    #expect(try await store.link() == link)

    let cache = ThreadCache()
    var pages = store.observeThread(thread, limit: 60, cache: cache).makeAsyncIterator()
    #expect(await pages.next() == page)
    #expect(steps.take() < 5_000)
    let known = cache.decodes.withLock { $0 }
    try await store.apply([said(10_002)])
    let later = try #require(await pages.next())
    #expect(steps.take() < 5_000)
    #expect(later.messages.last?.id == ulid("msg", 10_002))
    #expect(later.orders.compactMap(\.message) == [first])
    #expect(cache.decodes.withLock { $0 } == known + 1)
    #expect(try await store.messagesBack(to: first.id, in: thread) == 10_001)
  }

  /// A ping comes every fifteen seconds and changes nothing that the list of the bots shows.
  @Test func aPingDoesNotMakeTheListAnew() async throws {
    let threads = (100..<600).map { threadRecord(ulid("thr", $0)) }
    try await store.replace(with: snapshot(threads: threads))
    let steps = try await store.countSteps()
    var roster = store.observeRoster().makeAsyncIterator()
    #expect(await roster.next()?.threads.count == 500)
    let once = steps.take()
    #expect(once > 1000)
    for time in 1...20 { try await store.noteContact(at: time) }
    #expect(steps.take() < once)
  }

  @Test func storeOnDiskIsLeftOutOfBackups() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try Store(StoreLocation(folder: folder), of: "one")
    try store.close()
    let values = try folder.resourceValues(forKeys: [.isExcludedFromBackupKey])
    #expect(values.isExcludedFromBackup == true)
  }
}

@Suite struct OrderUpgradeTests {
  /// A page still names earlier orders, even after more than 400 events of other kinds.
  @Test func olderOrdersStayInReachAfterUpgrade() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let location = StoreLocation(folder: folder, key: Data(repeating: 7, count: 32))
    let old = try Store(location, of: "one")
    try await old.db.write { db in
      try db.execute(
        sql: """
          DROP INDEX IF EXISTS events_actions;
          DELETE FROM grdb_migrations WHERE identifier = 'thread action events';
          """)
    }
    func act(_ seq: Int, in talk: ThreadId = thread) -> EventFrame {
      let by = OrderedBy(messageId: ulid("msg", seq - 1), text: "Ordered")
      let change = ActionStateChanged(actionId: ulid("act", seq), state: .confirmed, ordered: by)
      return event(seq, .actionState(change), in: talk)
    }
    let first = message(1, "First", role: .owner)
    let second = message(3, "Second", role: .owner)
    try await old.replace(
      with: snapshot(
        seq: 3, threads: [threadRecord(), threadRecord(otherThread)], messages: [first, second]))
    try await old.backfill([act(2)], of: thread)
    try await old.apply([act(4), act(5, in: otherThread)])
    try await old.apply((6...2_000).map { event($0, .unknown("sample.kept", .object([:]))) })
    let before = try await old.link()
    try old.close()

    let upgraded = try Store(location, of: "one")
    #expect(try await upgraded.link() == before)
    let steps = try await upgraded.countSteps()
    let page = try await upgraded.thread(thread, limit: 1)
    #expect(steps.take() < 5_000)
    #expect(page.messages == [second])
    #expect(page.orders.map(\.at) == [2, 4])
    #expect(page.orders.compactMap(\.message) == [first, second])
    #expect(page.orders.map(\.back) == [2, 1])
    try upgraded.close()
  }
}

@Suite struct PurgeApplied {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  let canary = "canary-7431"

  /// A thread with the canary in message, card, composer, outbox and a file.
  private func filled() async throws -> Store {
    let store = try Store(StoreLocation(folder: folder), of: "one")
    try await store.replace(with: snapshot(threads: [threadRecord(), threadRecord(otherThread)]))
    let card = CardRecord(
      id: ulid("crd", 1), threadId: thread, state: .open, createdBy: .bot,
      body: .text(TextCard(markdown: canary)))
    try await store.apply([
      said(1, canary), event(2, .cardCreated(CardChanged(card: card))),
      said(3, "stays", in: otherThread),
    ])
    try await store.type(unsent(canary), in: thread)
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages", body: ["t": .string(canary)],
        threadId: thread), id: UUID(), at: 1)
    return store
  }

  @Test func theLiveEventLeavesOnlyIdsAndProof() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try await filled()
    #expect(try await store.everyText().contains(canary))
    let purge = purge(n: 4, refs: [thread], seqs: [1, 2])
    try await store.apply([event(4, .purgeApplied(purge), in: nil)])
    #expect(try await !store.everyText().contains(canary))
    #expect(try await store.thread(otherThread).messages.count == 1)
    let kept = ClientEntry(kind: .purge, id: "tmb_1", refs: [thread], proof: proof)
    #expect(try await store.ledger() == [kept])
    #expect(try await store.link().ledgerN == 4)
    try store.close()
    let bytes = try Data(contentsOf: folder.appending(path: "xinu.db"))
    #expect(bytes.range(of: Data(canary.utf8)) == nil)
  }

  @Test func aSnapshotIsNoShortcut() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = try await filled()
    let purge = MissedEntry(
      kind: .purge, id: "tmb_1", refs: [thread], proof: proof, n: 8, seqs: [1, 2])
    let key = MissedEntry(kind: .key, id: "key_1", refs: ["key_1"], proof: proof, n: 9)
    try await store.replace(with: snapshot(seq: 90, ledgerN: 9, missed: [purge, key], threads: []))
    #expect(try await !store.everyText().contains(canary))
    #expect(try await store.ledger().map(\.id) == ["tmb_1", "key_1"])
    let link = try await store.link()
    #expect(link.ledgerN == 9 && link.lastSeq == 90)
  }

  private func purge(n: Int, refs: [String], seqs: [Int]) -> XinuProtocol.PurgeApplied {
    XinuProtocol.PurgeApplied(n: n, tombstoneId: "tmb_1", refs: refs, seqs: seqs, proof: proof)
  }
}

@Suite struct LedgerOfThisDevice {
  private let device = DeviceRecord(
    id: "dev_2", name: "Mac", kind: .mac, state: .enrolled, lastSeenAt: 0, canApprove: true,
    approvalKeyId: "key_new", hostInstalled: false, presence: .active)

  private func told(_ change: DeviceChanged.Change, _ entry: ClientEntry?) -> EventFrame {
    let change = DeviceChanged(device: device, change: change, proof: proof, entry: entry)
    return event(1, .deviceChanged(change), in: nil)
  }

  @Test func theLineOfTheDaemonIsKeptWhole() async throws {
    let lines = [
      ClientEntry(kind: .device, id: "dev_2", refs: ["key_1", "key_2"], proof: proof),
      ClientEntry(kind: .key, id: "key_old", refs: ["dev_2"], proof: proof),
    ]
    for (change, line) in zip([DeviceChanged.Change.revoked, .approvalKeyReplaced], lines) {
      let store = try Store(.memory, of: "one")
      try await store.apply([told(change, line)])
      #expect(try await store.ledger() == [line])
    }
    // Without the line nothing is guessed. The next snapshot brings it.
    let store = try Store(.memory, of: "one")
    try await store.apply([told(.approvalKeyDropped, nil)])
    #expect(try await store.ledger().isEmpty)
  }

  @Test func aSnapshotRepairsALineThatWasKeptWrong() async throws {
    let store = try Store(.memory, of: "one")
    let wrong = ClientEntry(kind: .key, id: "dev_2", refs: [], proof: Proof(keyId: "", sig: ""))
    try await store.apply([told(.revoked, wrong)])
    let right = MissedEntry(kind: .device, id: "dev_2", refs: ["key_1"], proof: proof, n: 4)
    try await store.replace(with: snapshot(ledgerN: 4, missed: [right]))
    let kept = ClientEntry(kind: .device, id: "dev_2", refs: ["key_1"], proof: proof)
    #expect(try await store.ledger() == [kept])
  }
}
