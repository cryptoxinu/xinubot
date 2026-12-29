import Testing
import XinuProtocol

@testable import XinuStore

/// They wait for the next word of the store, and one that never comes may not hold up all other tests.
@Suite(.timeLimit(.minutes(2))) struct RosterTests {
  private func card(
    _ n: Int, _ body: CardRecord.Body, _ state: CardState = .open, in id: String = thread
  ) -> CardRecord {
    CardRecord(id: ulid("crd", n), threadId: id, state: state, createdBy: .bot, body: body)
  }

  private let question = CardRecord.Body.question(
    QuestionCard(prompt: "Which one?", options: ["A", "B"], allowFreeText: true))

  /// One thing that came in, which the owner has answered or not.
  private func digest(asksOwner: Bool, done: Bool? = nil) -> CardRecord.Body {
    .digest(
      DigestCard(
        title: "Mail", range: DigestRange(from: 0, to: 1, gaps: []), leftOut: 0,
        items: [
          DigestItem(
            id: "one", title: "The key", summary: "Where is it?",
            source: DigestSource(kind: "mail", ref: "1"), asksOwner: asksOwner,
            actions: [.open, .dismiss], done: done)
        ]))
  }

  /// Files that were found. A run waits for the choice, or the owner alone wants one.
  private func files(waits: Bool?) -> CardRecord.Body {
    .files(
      FilesCard(
        findId: ulid("fpk", 1), request: "the lease", for: waits == nil ? .chat : .work,
        candidates: [], more: 0, looked: [], waits: waits))
  }

  /// A call waits only while the owner has to say something or to sign.
  private func call(_ step: CallStep) -> CardRecord.Body {
    .call(
      CallCard(
        callId: ulid("act", 1), step: step, business: "Harbour Kitchen", number: "+13125550142",
        site: "harbour.example", asks: "A table for four",
        lookUps: CallLookUps(count: 1, micro: 8_000)))
  }

  /// What waits is counted once, over all bots: no plain text, nothing answered, nothing from an archived thread.
  @Test func onlyWhatNeedsTheOwnerWaits() async throws {
    let store = try Store(.memory, of: "one")
    var archived = threadRecord(otherThread)
    archived.archivedAt = 5
    try await store.replace(
      with: snapshot(
        threads: [threadRecord(), archived],
        cards: [
          card(1, question), card(2, .text(TextCard(markdown: "Good morning"))),
          card(3, question, .resolved), card(4, question, .expired), card(5, question),
          card(6, question, in: otherThread),
          card(7, .notice(NoticeCard(code: "budget", text: "Half is spent", actions: [.ack]))),
          card(8, .notice(NoticeCard(code: "files_changed", text: "Two files", actions: [.undo]))),
          card(10, .notice(NoticeCard(code: "reminder_changed", text: "Moved", actions: [.undo]))),
          card(9, .proposal(ProposalCard(proposalId: "prp_1", diff: "+ tea"))),
          card(11, digest(asksOwner: true)), card(12, digest(asksOwner: true, done: true)),
          card(13, digest(asksOwner: false)), card(14, digest(asksOwner: true, done: false)),
          card(15, files(waits: true)), card(16, files(waits: nil)),
          card(17, call(.sheet)), card(18, call(.calling)), card(19, call(.over)),
        ]))
    var contents = store.observeRoster().makeAsyncIterator()
    let content = try #require(await contents.next())
    #expect(content.waiting.map(\.id) == [1, 5, 7, 9, 11, 14, 15, 17].map { ulid("crd", $0) })
    // What nobody answered in time is not among the answered ones.
    #expect(content.earlier.map(\.id) == [ulid("crd", 3)])
    #expect(content.ranOut.map(\.id) == [ulid("crd", 4)])
    #expect(content.threads.map(\.waiting) == [8])
  }

  /// An empty list means "no bots" only after the daemon has said so, never at the first start.
  @Test func anEmptyListIsKnownOnlyAfterItWasRead() async throws {
    let store = try Store(.memory, of: "one")
    var before = store.observeRoster().makeAsyncIterator()
    #expect(try #require(await before.next()).isRead == false)
    try await store.replace(with: snapshot(threads: [], cards: []))
    var after = store.observeRoster().makeAsyncIterator()
    let content = try #require(await after.next())
    #expect(content.isRead)
    #expect(content.bots.isEmpty)
  }
}
