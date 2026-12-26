#if os(macOS)
  import Foundation
  import Testing
  import XinuDemo
  import XinuProtocol
  import XinuStore
  import XinuSync

  @testable import XinuCards
  @testable import XinuFeatures

  /// A card on a page of its own, as a notice opens it.
  @MainActor @Suite struct OpenedCardTests {
    /// A question that waits, and more said after it than a page of the talk holds.
    @Test func anOlderCardOpensAndSaysWhenItGoes() async throws {
      let (demo, workspace) = try await open()
      let thread = try #require(
        await demo.daemon.threads.first { $0.bot == "poppy" && $0.archivedAt == nil }?.id)
      let id = await demo.daemon.id("crd")
      await demo.daemon.add(
        card: CardRecord(
          id: id, threadId: thread, state: .open, createdBy: .bot,
          body: .text(TextCard(markdown: "The boat leaves at noon"))))
      for n in 0..<61 {
        let said = await demo.daemon.id("msg")
        await demo.daemon.add(
          message: MessageRecord(
            id: said, threadId: thread, role: .bot, source: .bot,
            blocks: [.text(TextBlock(text: "Later \(n)"))], origin: .agent, createdAt: 0))
      }
      let head = try #require(await demo.daemon.log.last?.seq)
      try await eventually("all of it is here") {
        try await workspace.store.link().lastSeq >= head
      }
      let page = try await workspace.store.thread(thread, limit: 60)
      #expect(page.more && !page.cards.contains { $0.id == id }, "it stands before the page")

      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      let heard = Heard(
        OpenedCard(
          id: id, thread: thread, stage: stage, workspace: workspace,
          roster: RosterModel(workspace: workspace)
        ) {})
      try await eventually("the page shows the card") {
        heard.words.contains { $0.contains("The boat leaves at noon") }
      }
      await demo.daemon.append(
        .purgeApplied(
          XinuProtocol.PurgeApplied(
            n: 1, tombstoneId: "tmb_1", refs: [id], seqs: [], proof: Proof(keyId: "k", sig: "s"))),
        in: nil)
      try await eventually("the page says that it is gone") {
        heard.words.contains { $0.contains("no longer here") }
      }
    }
  }
#endif
