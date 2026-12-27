#if os(macOS)
  import Foundation
  import Testing
  import XinuCardsTesting
  import XinuDemo
  import XinuProtocol
  import XinuStore
  import XinuSync

  @testable import XinuCards
  @testable import XinuFeatures

  /// A card on a page of its own, as a notice opens it.
  @MainActor @Suite struct OpenedCardTests {
    @Test func secondOpinionFollowsTheReturnedNoticeBeforeItArrives() async throws {
      let (demo, workspace) = try await open()
      let thread = try #require(
        await demo.daemon.threads.first { $0.bot == "poppy" && $0.archivedAt == nil }?.id)
      let run = await demo.daemon.id("run")
      let message = await demo.daemon.id("msg")
      await demo.daemon.add(
        message: MessageRecord(
          id: message, threadId: thread, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: "Four days."))], runId: run, origin: .agent, createdAt: 1))
      let model = ThreadModel(thread, workspace: workspace)
      let follow = Task { await model.follow() }
      defer { follow.cancel() }
      try await eventually("the answer is here") { model.stored.contains(message) }
      model.hasSecondOpinion = true
      let id = await demo.daemon.id("crd")
      let host = HarnessHost()
      host.answer = .object(["cardId": .string(id)])
      let stage = Stage(host: host, catalog: Catalog(registrations))
      await model.askForOpinion(message, stage: stage)
      #expect(stage.opened == id && stage.openedThread == thread)
      let heard = Heard(
        OpenedCard(
          id: id, thread: thread, stage: stage, workspace: workspace,
          roster: RosterModel(workspace: workspace)
        ) {})
      try await eventually("the notice is on its way") {
        heard.words.contains { $0.contains("Waiting for the second opinion notice") }
      }
      #expect(!heard.words.contains { $0.contains("no longer here") })
      await demo.daemon.add(
        card: CardRecord(
          id: id, threadId: thread, runId: run, state: .open, createdBy: .engine,
          body: Samples.notice("Asking another model.", code: "second_opinion", [.undo])))
      try await eventually("Undo is available without reopening") {
        heard.words.contains { $0.contains("Undo") }
      }
      // Asking again meanwhile only says why nobody else is asked. It stands before the comparison.
      let duplicate = await demo.daemon.id("crd")
      await demo.daemon.add(
        card: CardRecord(
          id: duplicate, threadId: thread, runId: run, state: .open, createdBy: .engine,
          body: Samples.notice(
            "A second opinion is being asked for already.", code: "second_opinion_over", [.ack])))
      await demo.daemon.update(id) {
        $0.state = .resolved
        $0.body = Samples.notice("Finished.", code: "second_opinion_over", [])
      }
      try await eventually("the notice changed") {
        heard.words.contains { $0.contains("Finished.") }
      }
      #expect(!heard.words.contains { $0.contains("Compare answers") })
      let result = await demo.daemon.id("crd")
      let view = await demo.daemon.id("vw")
      await demo.daemon.add(
        card: CardRecord(
          id: result, threadId: thread, runId: run, state: .open, createdBy: .engine,
          body: .view(ViewCard(viewId: view, rev: 1))))
      try await eventually("the comparison can be opened") {
        heard.words.contains { $0.contains("Compare answers") }
      }
      try await eventually("the talk has the comparison too") {
        model.content.cards.contains { $0.id == result }
      }
      let notice = try #require(model.content.cards.first { $0.id == id })
      let compare = try #require(CompareAnswers(notice: notice, model: model, stage: stage))
      compare.open()
      #expect(stage.opened == nil && stage.page == result)
      #expect(host.tries == 1 && host.queued.isEmpty)

      // The same answer is asked about twice more. The comparison of the first of these is gone.
      let (lost, again) = (await demo.daemon.id("crd"), await demo.daemon.id("crd"))
      for finished in [lost, again] {
        await demo.daemon.add(
          card: CardRecord(
            id: finished, threadId: thread, runId: run, state: .resolved, createdBy: .engine,
            body: Samples.notice("Finished.", code: "second_opinion_over", [])))
      }
      let (another, anotherView) = (await demo.daemon.id("crd"), await demo.daemon.id("vw"))
      await demo.daemon.add(
        card: CardRecord(
          id: another, threadId: thread, runId: run, state: .open, createdBy: .engine,
          body: .view(ViewCard(viewId: anotherView, rev: 1))))

      // Reopening a notice outside the current page must bring its own comparison with it.
      for n in 0..<61 {
        let next = await demo.daemon.id("msg")
        await demo.daemon.add(
          message: MessageRecord(
            id: next, threadId: thread, role: .bot, source: .bot,
            blocks: [.text(TextBlock(text: "Later \(n)"))], origin: .agent, createdAt: 0))
      }
      let head = try #require(await demo.daemon.log.last?.seq)
      try await eventually("the messages have arrived") {
        try await workspace.store.link().lastSeq >= head
      }
      let recent = try await workspace.store.thread(thread, limit: 60)
      let older = [id, duplicate, result, lost, again, another]
      #expect(recent.more && !recent.cards.contains { older.contains($0.id) })
      let pairs: [(CardId, CardId?)] = [
        (id, result), (duplicate, nil), (lost, nil), (again, another),
      ]
      for (opened, own) in pairs {
        var pages = workspace.store.observeThread(thread, limit: 60, card: opened)
          .makeAsyncIterator()
        let page = try #require(await pages.next())
        let pinned = try #require(page.cards.first { $0.id == opened })
        #expect(SecondOpinion.comparison(for: pinned, in: page.cards)?.id == own)
      }
    }

    /// A question that waits, and more said after it than a page of the talk holds.
    /// The Mac hears that it was looked at, once.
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
        ) {}
        .environment(\.scenePhase, .active))
      try await eventually("the page shows the card") {
        heard.words.contains { $0.contains("The boat leaves at noon") }
      }
      func told() async -> Int {
        await demo.daemon.log.filter {
          if case .cardSeen(let seen) = $0.payload { seen.card.id == id } else { false }
        }.count
      }
      try await eventually("the Mac hears that it was looked at") { await told() == 1 }
      // The owner scrolls up to it in the talk behind the page.
      let card = try #require(try await workspace.store.card(id))
      await ThreadModel(thread, workspace: workspace).saw(card)
      #expect(await told() == 1, "that is one look")
      await demo.daemon.append(
        .purgeApplied(
          XinuProtocol.PurgeApplied(
            n: 1, tombstoneId: "tmb_1", refs: [id], seqs: [], proof: Proof(keyId: "k", sig: "s"))),
        in: nil)
      try await eventually("the page says that it is gone") {
        heard.words.contains { $0.contains("no longer here") }
      }
    }

    /// A view that the owner keeps opens from the list alone, before the talk that it was made in is read.
    @Test func aKeptViewOpensFromTheListAndSaysWhenItGoes() async throws {
      let (demo, workspace) = try await open()
      let thread = try #require(
        await demo.daemon.threads.first { $0.bot == "poppy" && $0.archivedAt == nil }?.id)
      let (card, view) = (await demo.daemon.id("crd"), await demo.daemon.id("vw"))
      await demo.daemon.add(
        card: CardRecord(
          id: card, threadId: thread, state: .open, createdBy: .bot,
          body: .view(ViewCard(viewId: view, rev: 1))))
      let shown = KitView(
        id: view, rev: 1, title: "Boats to Bergen",
        blocks: [.text(ProseBlock(id: "words", text: "The boat leaves at noon"))])
      await demo.daemon.show(shown, card: card, in: thread)
      try await eventually("the list is here") { try await workspace.store.keptViews() != nil }

      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      let model = KeptViewsModel(stage: stage)
      let following = Task { await model.follow() }
      defer { following.cancel() }
      try await eventually("the model has it") { model.views != nil }
      await model.keep(view, bot: "Poppy")
      try await eventually("it is kept") { model.view(view) != nil }
      let heard = Heard(
        KeptViewPage(
          id: view, workspace: workspace, stage: stage, roster: RosterModel(workspace: workspace)
        ) {}.environment(model))
      try await eventually("the page shows the view") {
        heard.words.contains { $0.contains("The boat leaves at noon") }
      }
      let kept = try #require(model.view(view))
      #expect(await model.remove(kept))
      try await eventually("the page says that it is gone") {
        heard.words.contains { $0.contains("not kept any more") }
      }
      #expect(try await workspace.store.view(view) == nil, "nor is its copy")
    }

    /// The part of the talk that holds the card does not come. The page looks again when the Mac is back.
    @Test func aCardThatWasNotFoundYetIsLookedForAgain() async throws {
      let (demo, workspace) = try await open()
      let thread = try #require(
        await demo.daemon.threads.first { $0.bot == "poppy" && $0.archivedAt == nil }?.id)
      let id = await demo.daemon.id("crd")
      await demo.daemon.turn {
        $0.refusals["/threads"] = ErrorBody(code: .toolFailed, message: "", retryable: true)
      }
      let heard = Heard(
        OpenedCard(
          id: id, thread: thread, stage: Stage(host: workspace, catalog: Catalog(registrations)),
          workspace: workspace, roster: RosterModel(workspace: workspace)
        ) {})
      try await eventually("it was not found yet") {
        heard.words.contains { $0.contains("Not found yet") }
      }
      #expect(!heard.words.contains { $0.contains("no longer here") })
      #expect(heard.words.contains { $0.contains("Look again") })
      await demo.daemon.turn {
        $0.refusals = [:]
        $0.cut()
      }
      try await eventually("all was read, and it is nowhere") {
        heard.words.contains { $0.contains("no longer here") }
      }
    }
  }
#endif
