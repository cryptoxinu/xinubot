import Testing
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
