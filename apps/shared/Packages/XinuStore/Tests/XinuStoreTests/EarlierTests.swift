import Foundation
import Testing
import XinuProtocol

@testable import XinuStore

/// What a thread that goes on from another one shows of that one.
@Suite struct EarlierTests {
  private let store: Store
  private let third = "thr_01JZ0000000000000000000003"

  init() throws { store = try Store(.memory, of: "one") }

  private func began(_ seq: Int, _ thread: ThreadRecord) -> EventFrame {
    event(seq, .threadCreated(ThreadChanged(thread: thread)), in: thread.id)
  }

  private func goingOn(_ id: ThreadId, from thread: ThreadId, at seq: Int) -> ThreadRecord {
    var record = threadRecord(id)
    record.forkedFrom = ThreadFork(threadId: thread, messageId: ulid("msg", seq), seq: seq)
    return record
  }

  /// One, two and three are said, then another thread goes on from two.
  private func two() -> [EventFrame] {
    [
      began(1, threadRecord()), said(2, "one"), said(3, "two"), said(4, "three"),
      began(5, goingOn(otherThread, from: thread, at: 3)), said(6, "new", in: otherThread),
    ]
  }

  private func shown(_ id: ThreadId, limit: Int = 60) async throws -> [String] {
    try await store.thread(id, limit: limit).all.map(MessageText.of)
  }

  @Test func whatWasSaidUpToThereStandsBeforeIt() async throws {
    try await store.apply(two())
    let content = try await store.thread(otherThread)
    #expect(content.earlier.map(MessageText.of) == ["one", "two"])
    #expect(content.messages.map(MessageText.of) == ["new"])
    #expect(!content.more && content.older == nil)
    #expect(try await shown(thread) == ["one", "two", "three"], "the old one stays as it was")
  }

  @Test func aPageIsCountedOverBoth() async throws {
    try await store.apply(two())
    #expect(try await shown(otherThread, limit: 2) == ["two", "new"])
    #expect(try await store.thread(otherThread, limit: 2).more)
    #expect(try await shown(otherThread, limit: 1) == ["new"])
    #expect(try await store.thread(otherThread, limit: 1).more)
    #expect(try await !store.thread(otherThread, limit: 3).more)
  }

  /// Whoever reads further up loses nothing to what is said meanwhile, wherever the page began.
  @Test(arguments: [(1, ["new"]), (2, ["two", "new"])])
  func newWordsTakeNoneAwayAtTheStart(limit: Int, first: [String]) async throws {
    try await store.apply(two())
    let start = PageStart()
    var kept = store.observeThread(otherThread, limit: limit, from: start).makeAsyncIterator()
    var plain = store.observeThread(otherThread, limit: limit).makeAsyncIterator()
    #expect(await kept.next()?.all.map(MessageText.of) == first)
    #expect(await plain.next()?.all.map(MessageText.of) == first)
    for (index, words) in ["a", "b", "c"].enumerated() {
      try await store.apply([said(7 + index, words, in: otherThread)])
      let all = ["one", "two", "new", "a", "b", "c"].prefix(4 + index)
      let page = await kept.next()
      #expect(page?.all.map(MessageText.of) == Array(all.suffix(first.count + index + 1)))
      #expect(page?.more == true)
      #expect(await plain.next()?.all.map(MessageText.of) == Array(all.suffix(limit)))
    }
    // Whoever comes back to the talk finds it as it was, and what was said since.
    try await store.apply([said(10, "d", in: otherThread)])
    var again = store.observeThread(otherThread, limit: limit, from: start).makeAsyncIterator()
    #expect(await again.next()?.all.map(MessageText.of) == first + ["a", "b", "c", "d"])
  }

  @Test func anOrderCanOnlyLinkToItsOwnThread() async throws {
    let by = OrderedBy(messageId: ulid("msg", 3), text: "Ordered")
    let act = ActionStateChanged(actionId: ulid("act", 7), state: .confirmed, ordered: by)
    try await store.apply(two() + [event(7, .actionState(act), in: otherThread)])
    let page = try await store.thread(otherThread)
    #expect(page.earlier.last?.id == by.messageId)
    let order = try #require(page.orders.first)
    #expect(order.message == nil && order.back == 0)
    #expect(try await store.messagesBack(to: by.messageId, in: otherThread) == 0)
    #expect(try await store.messagesBack(to: by.messageId, in: thread) == 2)
  }

  @Test func aThirdOneShowsWhatWasSaidInBoth() async throws {
    try await store.apply(
      two() + [
        said(7, "not this", in: otherThread), began(8, goingOn(third, from: otherThread, at: 6)),
        said(9, "last", in: third),
      ])
    #expect(try await shown(third) == ["one", "two", "new", "last"])
  }

  /// A new device has the last messages only. Nothing is shown over a hole: first the thread's own beginning is asked
  /// for, then the old thread's.
  @Test func whatIsMissingInBetweenIsAskedForFirst() async throws {
    let threads = [threadRecord(), goingOn(otherThread, from: thread, at: 3)]
    try await store.replace(
      with: snapshot(
        seq: 6, threads: threads,
        messages: [message(3, "two"), message(4, "three"), message(6, "new", in: otherThread)]))
    #expect(try await shown(otherThread) == ["new"])
    #expect(try await store.thread(otherThread).older == otherThread)

    let events = two()
    try await store.backfill(Array(events[4...]), of: otherThread, isWhole: true)
    #expect(try await shown(otherThread) == ["two", "new"])
    #expect(try await store.thread(otherThread).older == thread)

    try await store.backfill([events[1]], of: thread)
    #expect(try await shown(otherThread) == ["one", "two", "new"])
    #expect(try await store.thread(otherThread).older == thread, "the Mac says that more comes")
    try await store.backfill([], of: thread, isWhole: true)
    #expect(try await store.thread(otherThread).older == nil)

    try await store.replace(with: snapshot(seq: 9, threads: threads))
    #expect(try await store.thread(otherThread).older == otherThread)
  }

  @Test func whatIsRemovedThereIsGoneHere() async throws {
    try await store.apply(two())
    func forget(_ seq: Int, _ gone: Int) async throws {
      let purge = XinuProtocol.PurgeApplied(
        n: seq, tombstoneId: "tmb_\(seq)", refs: [ulid("msg", gone)], seqs: [gone], proof: proof)
      try await store.apply([event(seq, .purgeApplied(purge), in: nil)])
    }
    // The message that it goes on from is the first to go.
    try await forget(7, 3)
    #expect(try await shown(otherThread) == ["one", "new"])
    try await forget(8, 2)
    let content = try await store.thread(otherThread)
    #expect(content.earlier.isEmpty && content.older == nil && !content.more)
    #expect(content.messages.map(MessageText.of) == ["new"])
  }
}

private enum MessageText {
  static func of(_ message: MessageRecord) -> String {
    if case .text(let block)? = message.blocks.first { block.text } else { "" }
  }
}
