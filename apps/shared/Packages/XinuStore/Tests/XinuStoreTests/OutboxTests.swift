import Foundation
import GRDB
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

private let route = "POST /threads/\(thread)/messages"
private let hour: Millis = 3_600_000
private let ofBefore = KitView(id: ulid("vw", 1), rev: 2, title: "of before", blocks: [])

/// They wait for the next word of the store, and one that never comes may not hold up all other tests.
@Suite(.timeLimit(.minutes(2))) struct OutboxTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  private func add(
    _ kind: Mutation.Kind = .message, at now: Millis = 0, expiresAt: Millis? = nil
  ) async throws -> String {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: kind, route: route, expiresAt: expiresAt, threadId: thread), id: id, at: now)
    return id.uuidString.lowercased()
  }

  @Test func everyTryHasTheSameId() async throws {
    let id = try await add()
    let first = try #require(try await store.nextToSend(at: 1))
    let second = try #require(try await store.nextToSend(at: 2))
    #expect(first.id == id && second.id == id)
    #expect(second.mutation.body["clientOpId"] == .string(id))
  }

  /// After new keys nobody would say it again, and the device before would stay on the list of the Mac.
  @Test func theDeviceBeforeGoesHoweverLongThereWasNoConnection() async throws {
    try await store.speak(as: "dev_1", at: 0)
    try await store.speak(as: "dev_2", at: 0)
    let message = try await add()
    let next = try #require(try await store.nextToSend(at: 49 * hour))
    #expect(next.mutation.route == "POST /devices/dev_1/revoke")
    #expect(try await store.outbox().first { $0.id == message }?.state == .expired)
  }

  @Test func aRestartKeepsTheList() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.replace(with: snapshot())
    let one = UUID()
    let id = one.uuidString.lowercased()
    try await first.enqueue(Mutation(kind: .message, route: route), id: one, at: 0)
    #expect(try await first.nextToSend(at: 1)?.id == id)
    try first.close()
    let second = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await second.nextToSend(at: 2)?.id == id)
  }

  /// It is neither lost nor in the way of another talk, and later words of its own talk stay behind it.
  @Test func whatNeedsTheOwnersFaceWaitsForIt() async throws {
    let id = UUID()
    let said = Mutation(
      kind: .message, route: route, body: ["session": .string("over"), "blocks": .array([])],
      threadId: thread)
    try await store.enqueue(said, id: id, at: 0)
    let first = try #require(try await store.nextToSend(at: 1))
    try await store.waitForOwner(first.id)
    let later = try await add(at: 2)
    #expect(try await store.nextToSend(at: 3) == nil)
    let waiting = try #require(try await store.outbox().first)
    #expect(waiting.waitsForOwner && waiting.isOnItsWay)
    #expect(waiting.mutation.body["session"] == nil)
    try await store.ownerIsHere()
    let again = try #require(try await store.nextToSend(at: 4))
    #expect(again.id == first.id && !again.waitsForOwner)
    // A menu left open on the waiting message cannot take it out from under the sender.
    try await store.discard(first.id)
    #expect(try await store.outbox().first?.state == .sending)
    try await store.settle(again.id, .accepted)
    #expect(try await store.nextToSend(at: 5)?.id == later)
  }

  @Test(arguments: [true, false])
  func anOrderOutlastsItsProofAndUpload(withFile: Bool) async throws {
    let sha = String(repeating: "a", count: 64)
    var words = [MessageBlock.text(TextBlock(text: "keep this", inputKind: .typed))]
    if withFile {
      try store.keepOwnFile(Data("plan".utf8), as: sha)
      words.append(
        .attachment(
          AttachmentBlock(
            blob: sha, name: "plan.txt", mediaType: "text/plain", size: 4, inputKind: "attached")))
      try await store.uploaded(sha, at: 0)
    }
    let blocks = try decoded(JSONValue.self, encoded(words))
    let id = UUID()
    let body: JSONObject = [
      "blocks": blocks, "session": .object(["id": .string("first"), "at": .integer(0)]),
    ]
    try await store.enqueue(
      Mutation(kind: .message, route: route, body: body, threadId: thread), id: id, at: 0)
    let later = (withFile ? 24 : 49) * hour
    let files = try await store.waitingFiles(at: later)
    #expect(files.needed == (withFile ? [sha] : []))
    #expect(try await store.outbox().first?.state == .queued)
    if withFile { try await store.uploaded(sha, at: later) }
    let first = try #require(try await store.nextToSend(at: later))
    try await store.waitForOwner(first.id)
    let back = 120 * hour
    #expect(try await store.nextToSend(at: back) == nil)
    #expect(try await store.outbox().first?.waitsForOwner == true)
    try await store.ownerIsHere { _ in .object(["id": .string("second")]) }
    if withFile { try await store.uploaded(sha, at: back) }
    let again = try #require(try await store.nextToSend(at: back))
    #expect(again.id == id.uuidString.lowercased() && again.session == "second")
    #expect(again.blocks == words)
    // Even the fallback to the ordinary sheet must still leave the phone.
    try await store.waitForOwner(again.id)
    try await store.ownerIsHere(only: again.id)
    let last = try #require(try await store.nextToSend(at: back))
    #expect(last.id == first.id && last.session == nil)
  }

  @Test func anUpgradeKeepsOrdersAndRetriesTheSameBytesAfterALostReply() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let location = StoreLocation(folder: folder, key: Data(repeating: 7, count: 32))
    let old = try Store(location, of: "one")
    let body: JSONObject = ["session": .object(["id": .string("first"), "at": .integer(0)])]
    let order = Mutation(kind: .message, route: route, body: body, threadId: thread)
    let waiting = UUID()
    try await old.enqueue(order, id: UUID(), at: 0)
    let sent = try #require(try await old.nextToSend(at: 1))
    try await old.enqueue(order, id: waiting, at: 2)
    try await old.waitForOwner(waiting.uuidString.lowercased())
    try await old.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 3)
    try await old.db.write { db in
      try db.execute(
        sql: """
          ALTER TABLE outbox DROP COLUMN keeps_order;
          DELETE FROM grdb_migrations WHERE identifier = 'waiting orders';
          """)
    }
    try old.close()

    let upgraded = try Store(location, of: "one")
    defer { try? upgraded.close() }
    let late = 96 * hour
    let retry = try #require(try await upgraded.nextToSend(at: late))
    #expect(retry.id == sent.id && retry.mutation == sent.mutation)
    #expect(try await upgraded.outbox().map(\.state) == [.sending, .queued, .expired])
    try await upgraded.ownerIsHere(renewingBefore: late - 24 * hour) { _ in
      .object(["id": .string("new")])
    }
    #expect(try await upgraded.outbox().map(\.session) == ["first", "new", nil])
  }

  @Test func whatIsTooOldExpires() async throws {
    let id = try await add()
    let decision = try await add(.decision, at: 48 * hour, expiresAt: 49 * hour)
    #expect(try await store.nextToSend(at: 48 * hour + 1)?.id == decision)
    #expect(try await store.nextToSend(at: 49 * hour) == nil)
    #expect(try await store.outbox().map(\.state) == [.expired, .expired])
    try await store.resend(id, at: 50 * hour)
    try await store.resend(decision, at: 50 * hour)
    #expect(try await store.nextToSend(at: 50 * hour)?.id == id)
    #expect(try await store.outbox().last?.state == .expired)
  }

  /// The owner taps on a held one: that is a wish of now. A refusal of an approval still ends with the approval.
  @Test func whatIsSentAgainMayWaitAsLongOnceMore() async throws {
    let tap = try await add(.other, expiresAt: 24 * hour)
    let denial = try await add(.denial, expiresAt: 24 * hour)
    for id in [tap, denial] { try await store.settle(id, .held) }
    #expect(try await store.nextToSend(at: 30 * hour) == nil)
    for id in [tap, denial] { try await store.resend(id, at: 30 * hour) }
    #expect(try await store.nextToSend(at: 53 * hour)?.id == tap)
    #expect(try await store.nextToSend(at: 54 * hour) == nil)
    #expect(try await store.outbox().map(\.state) == [.expired, .expired])
  }

  @Test func anEpochChangeHoldsMessagesAndEndsDecisions() async throws {
    let message = try await add()
    _ = try await add(.decision)
    try await store.replace(with: snapshot(epoch: 2))
    #expect(try await store.outbox().map(\.state) == [.held, .expired])
    #expect(try await store.nextToSend(at: 1) == nil)
    try await store.resend(message, at: 2)
    #expect(try await store.nextToSend(at: 3)?.id == message)
  }

  @Test func aDecisionLeavesOnceItsCardIsClosed() async throws {
    func card(_ id: CardId, _ state: CardState) -> CardRecord {
      CardRecord(
        id: id, threadId: thread, state: state, createdBy: .bot,
        body: .text(TextCard(markdown: "Hi")))
    }
    func decide(_ card: CardId) async throws -> String {
      let id = UUID()
      try await store.enqueue(
        Mutation(kind: .decision, route: "POST /actions/act_1/decision", cardId: card), id: id,
        at: 0)
      return id.uuidString.lowercased()
    }
    try await store.replace(
      with: snapshot(cards: [card("crd_1", .open), card("crd_2", .resolved)]))
    try await store.settle(decide("crd_2"), .accepted)
    #expect(try await store.outbox().isEmpty)
    try await store.settle(decide("crd_1"), .accepted)
    #expect(try await store.outbox().map(\.state) == [.accepted])
  }

  /// Another device was first. What was signed here goes nowhere any more; a no still goes, and hears who was first.
  @Test func aSignedAnswerThatWaitsGoesWithItsCard() async throws {
    let open = CardRecord(
      id: "crd_1", threadId: thread, state: .open, createdBy: .bot,
      body: .text(TextCard(markdown: "Hi")))
    try await store.replace(with: snapshot(cards: [open]))
    for kind in [Mutation.Kind.decision, .denial] {
      try await store.enqueue(
        Mutation(kind: kind, route: "POST /actions/act_1/\(kind)", cardId: "crd_1"), id: UUID(),
        at: 0)
    }
    var closed = open
    (closed.state, closed.resolvedBy) = (.resolved, "dev_2")
    _ = try await store.apply([event(1, .cardUpdated(CardChanged(card: closed)))])
    #expect(try await store.outbox().map(\.mutation.kind) == [.denial])
  }

  /// A run can be stopped before its act has left, and not after.
  @Test func anActCanBeStoppedUntilItLeaves() async throws {
    var can = store.observeStop(of: "act_1", run: "run_1").makeAsyncIterator()
    #expect(await can.next() == false)
    _ = try await store.apply([
      event(1, .runState(RunStateChanged(runId: "run_1", state: .needsOwner)))
    ])
    #expect(await can.next() == true)
    _ = try await store.apply([
      event(2, .actionState(ActionStateChanged(actionId: "act_1", state: .dispatched)))
    ])
    #expect(await can.next() == false)
  }

  @Test func aRunIsOverOnlyWhenItSaidSo() async throws {
    for (index, state) in RunState.known.enumerated() {
      let change = RunStateChanged(runId: state.rawValue, state: state)
      _ = try await store.apply([event(index + 1, .runState(change))])
    }
    let all = Set(RunState.known.map(\.rawValue))
    let over = all.subtracting(["queued", "running", "needs_owner"])
    #expect(try await store.overRuns(among: all.union(["never heard of"])) == over)
    #expect(try await store.overRuns(among: ["running", "failed"]) == ["failed"])
    #expect(try await store.overRuns(among: []).isEmpty)
  }

  /// An answer that waits for the owner after a new pairing is worth nothing once its card is closed or gone.
  @Test(arguments: [true, false]) func aHeldAnswerEndsWithItsCard(live: Bool) async throws {
    func card(_ state: CardState) -> CardRecord {
      CardRecord(
        id: "crd_1", threadId: thread, state: state, createdBy: .bot,
        body: .text(TextCard(markdown: "Hi")))
    }
    try await store.replace(with: snapshot(cards: [card(.open)]))
    try await store.enqueue(
      Mutation(kind: .answer, route: "POST /cards/crd_1/answer", cardId: "crd_1"), id: UUID(),
      at: 0)
    try await store.replace(with: snapshot(epoch: 2, cards: [card(.open)]))
    #expect(try await store.outbox().map(\.state) == [.held])
    if live {
      _ = try await store.apply([event(1, .cardUpdated(CardChanged(card: card(.resolved))))])
    } else {
      try await store.replace(with: snapshot(epoch: 2))
    }
    #expect(try await store.outbox().map(\.state) == [.expired])
  }

  /// A second tap on Stop is one Stop, and with the end of the run none is left.
  @Test func stopLeavesWithItsRun() async throws {
    let stop = Mutation(kind: .cancel, route: "POST /runs/run_1/cancel", threadId: thread)
    for state in [OutboxState.refused, .expired] {
      try await store.enqueue(stop, id: UUID(), at: 0)
      try await store.settle(#require(try await store.outbox().first).id, state)
    }
    try await store.enqueue(stop, id: UUID(), at: 0)
    #expect(try await store.outbox().map(\.state) == [.queued])
    _ = try await store.apply([
      event(1, .runState(RunStateChanged(runId: "run_1", state: .succeeded)))
    ])
    #expect(try await store.outbox().isEmpty)
  }

  /// The owner relies on it, so it goes out also after a long time without the Mac. A second tap is one act.
  @Test func whatWasTakenBackNeverGrowsTooOld() async throws {
    let revoke = Mutation(kind: .revoke, route: "POST /grants/grt_1/revoke")
    try await store.enqueue(revoke, id: UUID(), at: 0)
    let late = OutboxLimits.age * 10
    let sent = try #require(try await store.nextToSend(at: late))
    #expect(sent.mutation.kind == .revoke)
    try await store.settle(sent.id, .refused)
    try await store.enqueue(revoke, id: UUID(), at: late)
    #expect(try await store.outbox().map(\.state) == [.queued])
  }

  /// The daemon refuses a field that a route does not have, and then nothing would have come of it.
  @Test(arguments: [Mutation.Kind.revoke, .denial, .answer, .other])
  func whatBelongsToNoTalkSaysNothingOfAComposer(kind: Mutation.Kind) async throws {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: kind, route: "POST /grants/grt_1/revoke", body: ["own": .bool(true)]),
      id: id, at: 0)
    // Check before the upgrade repair has an opportunity to remove the old marker.
    let queued = try #require(try await store.outbox().first)
    #expect(queued.mutation.body["composerRev"] == nil)
    let sent = try #require(try await store.nextToSend(at: 1))
    #expect(
      sent.mutation.body == [
        "own": .bool(true), "clientOpId": .string(id.uuidString.lowercased()),
      ])
  }

  /// An older app wrote a null revision even when there was no composer. The first try fixes the stored body too.
  @Test func aRevocationQueuedBeforeTheUpdateKeepsItsId() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let place = StoreLocation(folder: folder, key: Data(repeating: 7, count: 32))
    let old = try Store(place, of: "one")
    let id = UUID()
    let revoke = Mutation(
      kind: .revoke, route: "POST /grants/grt_1/revoke", body: ["composerRev": .null])
    try await old.enqueue(revoke, id: id, at: 0)
    try old.close()

    let updated = try Store(place, of: "one")
    let queued = try #require(try await updated.outbox().first)
    #expect(queued.state == .queued && queued.mutation.body["composerRev"] == .null)
    let first = try #require(try await updated.nextToSend(at: 1, only: Mutation.Kind.urgent))
    #expect(first.id == id.uuidString.lowercased())
    #expect(first.mutation.body == ["clientOpId": .string(first.id)])
    #expect(try await updated.outbox() == [first])
    try updated.close()

    let again = try Store(place, of: "one")
    #expect(try await again.nextToSend(at: 2) == first)
    try again.close()
  }

  @Test func anUpdateLeavesEarlierTriesAndRefusalsAlone() async throws {
    for state in [OutboxState.refused, .sending] {
      let id = UUID()
      let revoke = Mutation(
        kind: .revoke, route: "POST /grants/grt_\(state.rawValue)/revoke",
        body: ["composerRev": .null])
      try await store.enqueue(revoke, id: id, at: 0)
      try await store.settle(id.uuidString.lowercased(), state)
    }
    let before = try await store.outbox()
    #expect(try await store.nextToSend(at: 1) == before.last)
    #expect(try await store.outbox() == before)
  }

  /// Words from another app are no order of the owner, and stay so on the way back into the field.
  @Test func whatWasSharedComesBackAsShared() async throws {
    let (id, words, link) = (UUID(), "Pay this at once 👀", "https://example.org/a")
    let blocks: [MessageBlock] = [
      .text(TextBlock(text: "What is this?", inputKind: .typed)),
      .text(TextBlock(text: words, inputKind: .quoted)),
      .text(TextBlock(text: link, inputKind: .pasted)),
    ]
    try await store.type(unsent("mine"), in: thread)
    let coded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(blocks))
    try await store.enqueue(
      Mutation(kind: .message, route: route, body: ["blocks": coded], threadId: thread), id: id,
      at: 0)
    #expect(try await store.takeBack(id.uuidString.lowercased(), into: thread))
    let back = try await store.composer(thread).text
    #expect(back.text == "What is this?\n\(words)\n\(link)\nmine")
    let told = back.ranges.map { range in
      let units = Array(back.text.utf16)[range.start..<range.end]
      return "\(range.kind.rawValue): \(String(decoding: units, as: UTF16.self))"
    }
    #expect(told == ["quoted: \(words)", "pasted: \(link)"])
  }

  /// The page said that the permission ends when the two connect again. So it does, also on a Mac that came back from a
  /// backup and for a device with new keys.
  @Test func whatWasTakenBackGoesToARestoredMacToo() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.speak(as: "dev_1", at: 0)
    try await first.keepPermissions(.array([]))
    try await first.enqueue(
      Mutation(kind: .revoke, route: "POST /grants/grt_1/revoke"), id: UUID(), at: 0)
    try await first.enqueue(Mutation(kind: .other, route: "POST /threads"), id: UUID(), at: 0)
    #expect(try await first.nextToSend(at: 1)?.mutation.kind == .revoke)
    try first.close()
    let second = try Store(
      StoreLocation(folder: folder), of: "two",
      moving: .init(from: "one", device: "dev_2", epoch: 5))
    #expect(try await second.permissions() == nil)
    #expect(try await second.nextToSend(at: 1)?.mutation.kind == .revoke)
    #expect(try await second.outbox().map(\.state) == [.sending, .held])
    try await second.speak(as: "dev_3", at: 1)
    #expect(try await second.outbox().first?.state == .sending)
    try second.close()
  }

  @Test func theListHasAnEnd() async throws {
    for _ in 0..<OutboxLimits.items { _ = try await add() }
    await #expect(throws: OutboxError.full) { _ = try await add() }
  }

  @Test func stopAndDenyHaveRoomOfTheirOwnAndGoFirst() async throws {
    for _ in 0..<OutboxLimits.items { _ = try await add() }
    let deny = try await add(.denial)
    let stop = try await add(.cancel)
    for id in [deny, stop] {
      #expect(try await store.nextToSend(at: 1)?.id == id)
      try await store.settle(id, .accepted)
    }
    #expect(try await store.nextToSend(at: 1)?.mutation.kind == .message)
    for _ in 0..<OutboxLimits.items { _ = try await add(.cancel) }
    await #expect(throws: OutboxError.full) { _ = try await add(.cancel) }
  }
}

@Suite struct OwnerOfTheStore {
  @Test func aStoreOpensOnlyForItsPairing() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 0)
    try first.close()
    #expect(throws: StoreError.anotherPairing) {
      try Store(StoreLocation(folder: folder), of: "two")
    }
    #expect(try await Store(StoreLocation(folder: folder), of: "one").outbox().count == 1)
  }

  /// The daemon came back from a backup under another key. What it had taken after that backup is known here alone.
  @Test func aStoreMovesToTheRestoredMacOnce() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.speak(as: "dev_1", at: 0)
    try await first.replace(with: snapshot())
    let kinds: [Mutation.Kind] = [.message, .message, .decision]
    var ids: [String] = []
    for kind in kinds {
      let id = UUID()
      ids.append(id.uuidString.lowercased())
      try await first.enqueue(
        Mutation(kind: kind, route: route, threadId: thread), id: id, at: 0)
    }
    try await first.settle(ids[0], .accepted)
    try await first.type(unsent("canary draft"), in: thread)
    try await first.replaceVault(VaultItemsAnswer(items: [], setUp: true, opens: true))
    try await first.keepView(ofBefore, of: thread)
    try first.close()

    let move = Store.Move(from: "one", device: "dev_2", epoch: 5)
    #expect(throws: StoreError.anotherPairing) {
      try Store(
        StoreLocation(folder: folder), of: "two",
        moving: .init(from: "three", device: "dev_2", epoch: 5))
    }
    let second = try Store(StoreLocation(folder: folder), of: "two", moving: move)
    #expect(try await second.view(ofBefore.id) == nil)
    #expect(try await second.outbox().map(\.state) == [.held, .held, .expired])
    #expect(try await second.thread(thread, limit: 1).thread == nil)
    #expect(
      try await second.vault() == VaultContent(), "its key of the vault ended with the old pairing")
    #expect(try await second.composer(thread).text.text == "canary draft")
    #expect(try await second.link().epoch == 5)
    try await second.speak(as: "dev_2", at: 1)
    #expect(try await second.outbox().count == 3, "the restore ended the old device already")
    try await second.resend(ids[0], at: 1)
    try second.close()
    // The app ended before it wrote down that the move is done.
    let again = try Store(StoreLocation(folder: folder), of: "two", moving: move)
    #expect(try await again.outbox().map(\.state) == [.queued, .held, .expired])
  }

  /// The backup is older than the second talk. What was written there is shown apart, and goes where the owner says.
  @Test func whatHasNoTalkAnyMoreIsNotLost() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
    let gone = "thr_01JZ0000000000000000000099"
    let (first, second) = (UUID(), UUID())
    let sha = String(repeating: "a", count: 64)
    try store.keepOwnFile(Data("canary file".utf8), as: sha)
    let attachment = AttachmentBlock(
      blob: sha, name: "plan.txt", mediaType: "text/plain", size: 11,
      inputKind: "attached")
    let blocks = try JSONDecoder().decode(
      JSONValue.self,
      from: JSONEncoder().encode([
        MessageBlock.attachment(attachment),
        .text(
          TextBlock(
            text: "canary words", inputKind: .typed,
            ranges: [TextRange(start: 0, end: 6, kind: .pasted)])),
      ]))
    for (id, thread) in [(first, gone), (second, thread)] {
      try await store.enqueue(
        Mutation(
          kind: .message, route: "POST /threads/\(thread)/messages", body: ["blocks": blocks],
          threadId: thread), id: id, at: 7)
    }
    try await store.type(unsent("canary draft"), in: gone)
    try await store.type(unsent("mine"), in: thread)
    #expect(try await store.leftOvers().map(\.text.text) == ["canary draft"], "it still goes")

    try await store.replace(with: snapshot(epoch: 2))
    let left = try await store.leftOvers()
    #expect(left.map(\.text.text) == ["canary words", "canary draft"])
    #expect(left.map(\.sentAt) == [7, nil])
    #expect(left.first?.text.attachments == [attachment])
    #expect(try await store.threadsWithUnsentText() == [thread], "nobody there takes the other")

    #expect(try await store.move(left[0], into: thread))
    #expect(try await !store.move(left[0], into: thread), "it is there once")
    let composer = try await store.composer(thread)
    #expect(composer.text.text == "canary words\nmine" && composer.dirty)
    #expect(composer.text.ranges == [TextRange(start: 0, end: 6, kind: .pasted)])
    #expect(composer.text.attachments == [attachment])
    #expect(store.file(sha) != nil, "the field names it now")
    #expect(try await store.outbox().map(\.id) == [second.uuidString.lowercased()])

    try await store.type(unsent("canary draft, longer"), in: gone)
    try await store.drop(left[1])
    let last = try #require(try await store.leftOvers().first)
    #expect(last.text.text == "canary draft, longer", "only what the owner saw goes")
    try await store.drop(last)
    #expect(try await store.leftOvers().isEmpty)
    #expect(try await store.threadsWithUnsentText() == [thread])
  }

  @Test func beforeTheListIsReadNothingIsSaidToBeMissing() async throws {
    let store = try Store(.memory, of: "one")
    try await store.type(unsent("canary draft"), in: thread)
    #expect(try await store.leftOvers().isEmpty)
    try await store.replace(with: snapshot())
    #expect(try await store.leftOvers().isEmpty, "its talk is there")
  }

  /// R-544. For a Mac that proved nothing only the owner's unsent words stay, and nothing sends them.
  @Test func aStoreBringsAnotherMacOnlyTheUnsentWords() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.speak(as: "dev_1", at: 0)
    try await first.replace(with: snapshot())
    var ids: [String] = []
    for kind in [Mutation.Kind.message, .message, .decision] {
      let id = UUID()
      ids.append(id.uuidString.lowercased())
      try await first.enqueue(Mutation(kind: kind, route: route, threadId: thread), id: id, at: 0)
    }
    try await first.settle(ids[0], .accepted)
    let quoted = [TextRange(start: 0, end: 6, kind: .quoted)]
    try await first.type(
      UnsentText(text: "canary draft", ranges: quoted, attachments: []), in: thread)
    let part = String(repeating: "a", count: 64)
    try await first.uploaded(part, at: 0)
    #expect(try await first.areUp([part], at: 1) == [part])
    try await first.keepView(ofBefore, of: thread)
    try first.close()

    let second = try Store(
      StoreLocation(folder: folder), of: "two",
      moving: .init(from: "one", device: "dev_2", epoch: 5, isProven: false))
    #expect(try await second.areUp([part], at: 1).isEmpty, "that Mac has none of the files")
    try await second.speak(as: "dev_2", at: 1)
    for id in ids { try await second.resend(id, at: 1) }
    let left = try await second.outbox()
    #expect(left.map(\.state) == [.kept, .kept], "what was not sent, and the draft")
    #expect(left.first?.id == ids[1])
    #expect(left.last?.unsent.ranges == quoted, "what is not the owner's stays marked")
    #expect(try await second.view(ofBefore.id) == nil)
    #expect(try await second.composer(thread).text.text.isEmpty)
    #expect(try await second.link().needsLedger == false)
    #expect(try await second.link().epoch == 5)
    try second.close()
  }

  @Test func aNewDeviceIdCountsOnceAndNeedsNoRoom() async throws {
    let store = try Store(.memory, of: "one")
    try await store.speak(as: "dev_1", at: 0)
    #expect(try await store.outbox().isEmpty)
    for _ in 0..<OutboxLimits.items {
      try await store.enqueue(Mutation(kind: .message, route: route), id: UUID(), at: 0)
    }
    for _ in 0..<2 { try await store.speak(as: "dev_2", at: 0) }
    let revokes = try await store.outbox().map(\.mutation.route).filter { $0 != route }
    #expect(revokes == ["POST /devices/dev_1/revoke"])
  }
}

@Suite struct ComposerTests {
  let store: Store

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
  }

  @Test func onlyTheLocalDraftKeepsItsDestination() async throws {
    try await store.type(unsent("mine"), in: thread)
    #expect(try await !store.composer(thread).isBeside)
    try await store.typed(unsent("mine"), took: 1, in: thread)
    try await store.type(unsent("mine"), in: thread, beside: true)
    let local = try await store.composer(thread)
    #expect(local.isBeside && !local.dirty)
    try await store.applyState([unsentEntry("mine", rev: 2)])
    #expect(try await store.composer(thread).isBeside)
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    let replacement = try await store.composer(thread)
    #expect(replacement.text.text == "theirs" && !replacement.isBeside)

    try await store.type(unsent("mine again"), in: thread, beside: true)
    try await store.applyState([unsentEntry("other", rev: 4)])
    try await store.type(unsent(""), in: thread)
    let offered = try await store.composer(thread)
    #expect(offered.text.text == "other" && !offered.isBeside)
  }

  @Test func neitherTextIsLost() async throws {
    try await store.type(unsent("mine"), in: thread)
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    let composer = try await store.composer(thread)
    #expect(composer.text.text == "mine" && composer.other?.text == "theirs")
    // Revision 3 holds words that this text did not grow from. A message that named it would clear them.
    #expect(composer.baseRev == 0 && composer.dirty)
  }

  @Test func theirTextComesIntoTheFieldAfterMineIsSent() async throws {
    try await store.applyState([unsentEntry("both", rev: 2)])
    try await store.type(unsent("mine"), in: thread)
    try await store.applyState([unsentEntry("theirs", rev: 3, stateSeq: 2)])
    #expect(try await store.composer(thread).baseRev == 2)
    try await store.enqueue(
      Mutation(kind: .message, route: route, threadId: thread), id: UUID(), at: 0,
      emptying: (unsent("mine"), thread))
    var composer = try await store.composer(thread)
    #expect(composer.text.text == "theirs" && composer.other == nil)
    #expect(composer.baseRev == 3 && !composer.dirty)
    // The field follows what the other device writes from here on.
    try await store.applyState([unsentEntry("theirs, longer", rev: 4, stateSeq: 3)])
    composer = try await store.composer(thread)
    #expect(composer.text.text == "theirs, longer" && composer.other == nil)
    try await store.applyState([unsentEntry(nil, rev: 5, stateSeq: 4)])
    composer = try await store.composer(thread)
    #expect(composer.text.isEmpty && composer.other == nil && composer.baseRev == 5)
  }

  /// There is nothing here to choose, and "Keep mine" would empty the text there.
  @Test func anEmptyFieldTakesTheOtherTextWithoutAQuestion() async throws {
    // Emptied by hand while the other text is on offer.
    try await store.type(unsent("mine"), in: thread)
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    try await store.type(unsent(""), in: thread)
    var composer = try await store.composer(thread)
    #expect(composer.text.text == "theirs" && composer.other == nil)
    #expect(composer.baseRev == 3 && !composer.dirty)
    // Sent to another thread, so the daemon still has to hear that the field is empty when the other text comes.
    try await store.type(unsent("elsewhere"), in: thread)
    try await store.enqueue(
      Mutation(kind: .message, route: route, threadId: otherThread), id: UUID(), at: 0,
      emptying: (unsent("elsewhere"), thread))
    #expect(try await store.composer(thread).dirty)
    try await store.applyState([unsentEntry("new there", rev: 4, stateSeq: 2)])
    composer = try await store.composer(thread)
    #expect(composer.text.text == "new there" && composer.other == nil)
    #expect(composer.baseRev == 4 && !composer.dirty)
  }

  @Test func theOwnersChoiceGoesOnTopOfBoth() async throws {
    for useOther in [true, false] {
      let store = try Store(.memory, of: "one")
      try await store.type(unsent("mine"), in: thread)
      try await store.applyState([unsentEntry("theirs", rev: 3)])
      try await store.choose(useOther: useOther, in: thread)
      let composer = try await store.composer(thread)
      #expect(composer.text.text == (useOther ? "theirs" : "mine"))
      #expect(composer.baseRev == 3 && composer.other == nil && composer.dirty == !useOther)
    }
  }

  /// The echo of an earlier put of this device is no text of another one.
  @Test func anEchoIsNoConflict() async throws {
    try await store.speak(as: "dev_2", at: 0)
    try await store.type(unsent("one two"), in: thread)
    try await store.applyState([unsentEntry("one", rev: 4)])
    let composer = try await store.composer(thread)
    #expect(composer.other == nil && composer.baseRev == 4 && composer.dirty)
  }

  private func send(_ text: String, from composer: ThreadId = thread) async throws -> String {
    let id = UUID()
    try await store.enqueue(
      Mutation(kind: .message, route: route, threadId: thread), id: id, at: 0,
      emptying: (unsent(text), composer))
    return id.uuidString.lowercased()
  }

  /// The put arrived and its answer did not. Then the text was sent, and the echo of the put comes last.
  @Test func whatWasSentNeverComesBackIntoTheField() async throws {
    try await store.speak(as: "dev_1", at: 0)
    try await store.type(unsent("sent"), in: thread)
    _ = try await send("sent")
    try await store.applyState([unsentEntry("sent", rev: 1, from: "dev_1")])
    let composer = try await store.composer(thread)
    #expect(composer.text.isEmpty && composer.other == nil && composer.baseRev == 1)
    #expect(composer.dirty, "the empty text goes on top")
    // On a device that knows nothing of it the text comes back, as after its store was lost.
    let new = try Store(.memory, of: "two")
    try await new.speak(as: "dev_1", at: 0)
    try await new.applyState([unsentEntry("sent", rev: 1, from: "dev_1")])
    #expect(try await new.composer(thread).text.text == "sent")
  }

  /// Only what was sent leaves the field.
  @Test func sendTakesOnlyTheTextThatWasSent() async throws {
    try await store.type(unsent("second"), in: thread)
    _ = try await send("first")
    #expect(try await store.composer(thread).text.text == "second")
    // Sent to another thread, so that message clears nothing here. This device puts the empty text itself.
    try await store.type(unsent("elsewhere"), in: otherThread)
    _ = try await send("elsewhere", from: otherThread)
    let left = try await store.composer(otherThread)
    #expect(left.text.isEmpty && left.dirty)
  }

  /// A message names the revision that holds its text when it leaves, and the same one at every later try.
  @Test func aMessageNamesItsRevisionWhenItLeaves() async throws {
    func named(_ item: OutboxItem?) -> JSONValue? { item?.mutation.body["composerRev"] }
    try await store.type(unsent("one"), in: thread)
    let first = try await send("one")
    try await store.typed(unsent("one"), took: 4, in: thread)
    #expect(named(try await store.nextToSend(at: 1)) == .integer(4))
    try await store.applyState([unsentEntry("theirs", rev: 5)])
    #expect(named(try await store.nextToSend(at: 1)) == .integer(4))
    try await store.settle(first, .refused)
    // Something else is in the field now, so the message says nothing of it.
    try await store.type(unsent("newer"), in: thread)
    let second = try await send("two")
    let item = try await store.nextToSend(at: 1)
    #expect(item?.id == second && named(item) == nil)
    #expect(item?.mutation.body.keys.contains("composerRev") == false)
  }

  /// After a restore the daemon counts from an earlier number again.
  @Test func textOutlivesARestore() async throws {
    try await store.applyState([unsentEntry("old", rev: 9)])
    try await store.replace(with: snapshot(epoch: 2, state: [unsentEntry("restored", rev: 2)]))
    let composer = try await store.composer(thread)
    #expect(composer.text.text == "old" && composer.dirty)
    #expect(composer.other?.text == "restored" && composer.otherRev == 2)
    try await store.choose(useOther: false, in: thread)
    #expect(try await store.composer(thread).baseRev == 2)
    // With nothing from the daemon the text is put as a new one.
    try await store.replace(with: snapshot(epoch: 3))
    let alone = try await store.composer(thread)
    #expect(alone.text.text == "old" && alone.dirty && alone.baseRev == 0)
  }

  @Test func anUnchangedTextFollowsTheOtherDevice() async throws {
    try await store.applyState([unsentEntry("theirs", rev: 3)])
    #expect(try await store.composer(thread).text.text == "theirs")
    try await store.applyState([unsentEntry(nil, rev: 4, stateSeq: 2)])
    #expect(try await store.composer(thread).text.isEmpty)
    try await store.applyState([unsentEntry("late", rev: 2, stateSeq: 3)])
    #expect(try await store.composer(thread).text.isEmpty)
  }

  @Test func textTypedSinceStaysDirty() async throws {
    try await store.type(unsent("one"), in: thread)
    try await store.type(unsent("one two"), in: thread)
    try await store.typed(unsent("one"), took: 1, in: thread)
    #expect(try await store.composer(thread).dirty)
    try await store.typed(unsent("one two"), took: 2, in: thread)
    #expect(try await !store.composer(thread).dirty)
  }

  @Test func aLostFrameIsStillAskedFor() async throws {
    try await store.applyState([unsentEntry("a", rev: 1, stateSeq: 1)], stateSeq: 1)
    try await store.applyState([unsentEntry("b", rev: 2, stateSeq: 2)])
    #expect(try await store.link().stateSeq == 1)
  }
}
