import Foundation
import GRDB
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// A bot that answers in a talk from a thread of its own: the talk knows that it is at work, and the list of the bots
/// knows that its thread is no talk.
@Suite struct AsideTests {
  private let store: Store
  private static let question = ulid("msg", 2)

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(
      with: snapshot(threads: [threadRecord(), threadRecord(otherThread, title: "A question")]))
    _ = try await store.apply([
      event(1, .runState(RunStateChanged(runId: "run_job", state: .running))),
      event(2, .messageCreated(MessageCreated(message: Self.asked()))),
      event(3, .runState(RunStateChanged(runId: "run_aside", state: .running)), in: otherThread),
    ])
  }

  private static func asked() -> MessageRecord {
    var asked = message(2, "And how long does it take?", role: .owner)
    (asked.runId, asked.beside) = ("run_aside", true)
    return asked
  }

  private func line(_ n: Int, from guest: Slug, run: RunId) -> EventFrame {
    var line = message(n, "Rex was called into this talk.", role: .system)
    (line.runId, line.guest, line.asked) = (run, guest, Self.question)
    return event(n, .messageCreated(MessageCreated(message: line)))
  }

  /// To look for words the app asks for the whole talk. One more than the largest number ended the app.
  @Test func theWholeTalkIsReadWithoutALimit() async throws {
    let all = try await store.thread(thread).all.map(\.id)
    #expect(!all.isEmpty)
    let whole = try await store.thread(thread, limit: .max)
    #expect(whole.all.map(\.id) == all && !whole.more)
  }

  @Test func theJobStaysTheRunOfItsTalkWhileAnotherAnswers() async throws {
    let talk = try await store.thread(thread)
    #expect(talk.run?.id == "run_job")
    #expect(talk.asides.map(\.id) == ["run_aside"] && talk.asides.first?.guest == nil)
    #expect(try await store.thread(otherThread).asides.isEmpty)
    _ = try await store.apply([
      event(4, .runState(RunStateChanged(runId: "run_aside", state: .succeeded)), in: otherThread)
    ])
    #expect(try await store.thread(thread).asides.isEmpty)
  }

  @Test func whoWasCalledIsKnownByName() async throws {
    _ = try await store.apply([
      line(4, from: "rex", run: "run_aside"), line(5, from: "mara", run: "run_second"),
      event(6, .runState(RunStateChanged(runId: "run_second", state: .queued)), in: "thr_third"),
    ])
    let asides = try await store.thread(thread).asides
    #expect(asides.map(\.guest) == ["rex", "mara"])
  }

  @Test func itsThreadIsNoTalk() async throws {
    var lists = store.observeRoster().makeAsyncIterator()
    let all = try #require(await lists.next()).threads
    #expect(all.filter(\.isAside).map(\.id) == [otherThread])
  }

  /// A device that is paired later hears of no run that is over. The words that began it say whose thread it is.
  @Test func itsThreadIsNoTalkForANewDeviceEither() async throws {
    var began = message(3, "You asked something beside the work.", in: otherThread, role: .peer)
    began.runId = "run_aside"
    let new = try Store(.memory, of: "two")
    try await new.replace(
      with: snapshot(
        threads: [threadRecord(), threadRecord(otherThread, title: "A question")],
        messages: [Self.asked(), began]))
    var lists = new.observeRoster().makeAsyncIterator()
    let all = try #require(await lists.next()).threads
    #expect(all.filter(\.isAside).map(\.id) == [otherThread])
  }

  @Test func whatWasPutAwayStandsForItself() async throws {
    var record = threadRecord()
    record.archivedAt = 5
    _ = try await store.apply([event(4, .threadUpdated(ThreadChanged(thread: record)))])
    var lists = store.observeRoster().makeAsyncIterator()
    let list = try #require(await lists.next())
    #expect(list.away.map(\.id) == [thread] && list.threads.map(\.id) == [otherThread])
  }
}

/// A retained mirror can go on from its cursor without ever getting another snapshot.
@Suite struct AsideUpgradeTests {
  @Test(arguments: [false, true]) func retainedQuestionsAndGuests(isSealed: Bool) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let location = StoreLocation(
      folder: folder, key: isSealed ? Data(repeating: 7, count: 32) : nil)
    let old = try Store(location, of: "one")
    let side = ulid("thr", 3)
    let guestRun = ulid("run", 1)
    let sideRun = ulid("run", 2)
    var guest = threadRecord(otherThread, title: "Called into a talk with Sage")
    guest.bot = "rex"
    var began = message(
      3, "You called it into another talk by its name.", in: otherThread, role: .peer)
    began.runId = guestRun
    var answer = message(6, "The last train leaves at ten.", role: .peer)
    (answer.runId, answer.guest, answer.asked) = (guestRun, "rex", ulid("msg", 1))
    var question = message(8, "How long is the walk?", role: .owner)
    (question.runId, question.beside, question.origin) = (sideRun, true, .owner)
    let job = ulid("run", 3)
    // The completed guest has no run in the snapshot. Its answer comes from an older page.
    try await old.replace(
      with: snapshot(
        seq: 10,
        threads: [threadRecord(), guest, threadRecord(side, title: "A question beside the work")],
        messages: [began, question],
        runs: [
          SnapshotRun(
            threadId: thread, startedAt: 7, run: RunStateChanged(runId: job, state: .running)),
          SnapshotRun(
            threadId: side, startedAt: 9, run: RunStateChanged(runId: sideRun, state: .running)),
        ]))
    try await old.backfill([event(6, .messageCreated(MessageCreated(message: answer)))], of: thread)
    try await old.type(unsent("Which platform?"), in: thread)
    let before = try await old.link()
    // Reopen from before the table existed, or from the release that left it empty.
    try await old.db.write { db in
      try db.execute(sql: "DELETE FROM grdb_migrations WHERE identifier = 'index retained asides'")
      if isSealed {
        try db.execute(sql: "DELETE FROM asides")
      } else {
        try db.execute(
          sql: """
            DROP TABLE asides;
            DROP INDEX messages_run;
            DELETE FROM grdb_migrations WHERE identifier = 'asides';
            """)
      }
    }
    try old.close()

    let upgraded = try Store(location, of: "one")
    #expect(try await upgraded.link() == before)
    #expect(try await upgraded.firstSeq(of: thread) == 6)
    #expect(try await upgraded.composer(thread).text == unsent("Which platform?"))
    let talk = try await upgraded.thread(thread)
    #expect(talk.messages == [answer, question])
    #expect(talk.run?.id == job)
    #expect(talk.asides.map(\.id) == [sideRun])
    #expect(talk.asides.first?.guest == nil)
    let name = try await upgraded.db.read { db in
      try String.fetchOne(
        db, sql: "SELECT opened(bot) FROM asides WHERE run_id = ?", arguments: [guestRun])
    }
    #expect(name == "rex")
    let edit = MessageBlockDone(
      messageId: question.id, blockIndex: 0, block: .text(TextBlock(text: "How far is the walk?")))
    try await upgraded.apply([
      event(11, .messageBlock(edit)),
      event(12, .runState(RunStateChanged(runId: sideRun, state: .succeeded)), in: side),
    ])
    try await upgraded.backfill(
      [event(8, .messageCreated(MessageCreated(message: question)))], of: thread)
    let later = try await upgraded.thread(thread)
    #expect(later.asides.isEmpty && later.run?.id == job)
    #expect(later.messages.last?.blocks == [edit.block])
    var lists = upgraded.observeRoster().makeAsyncIterator()
    let all = try #require(await lists.next()).threads
    #expect(Set(all.filter(\.isAside).map(\.id)) == [otherThread, side])
    try upgraded.close()
  }
}
