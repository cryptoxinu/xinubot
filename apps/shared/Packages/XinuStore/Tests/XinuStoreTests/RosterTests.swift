import Testing
import XinuProtocol

@testable import XinuStore

@Suite struct RosterTests {
  private func card(
    _ n: Int, _ body: CardRecord.Body, _ state: CardState = .open, in id: String = thread
  ) -> CardRecord {
    CardRecord(id: ulid("crd", n), threadId: id, state: state, createdBy: .bot, body: body)
  }

  private let question = CardRecord.Body.question(
    QuestionCard(prompt: "Which one?", options: ["A", "B"], allowFreeText: true))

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
        ]))
    var contents = store.observeRoster().makeAsyncIterator()
    let content = try #require(await contents.next())
    #expect(content.waiting.map(\.id) == [1, 5, 7, 9].map { ulid("crd", $0) })
    // What nobody answered in time is not among the answered ones.
    #expect(content.earlier.map(\.id) == [ulid("crd", 3)])
    #expect(content.ranOut.map(\.id) == [ulid("crd", 4)])
    #expect(content.threads.map(\.waiting) == [4])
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
