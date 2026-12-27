import Testing
import XinuCardsTesting
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

@MainActor @Suite struct SecondOpinionTests {
  private let answer = MessageRecord(
    id: "msg_answer", threadId: "thr_here", role: .bot, source: .bot,
    blocks: [.text(TextBlock(text: "Four days."))], runId: "run_first", origin: .agent,
    createdAt: 1)
  private let asking = Samples().card(
    Samples.notice("Asking another model.", code: "second_opinion", [.undo]))
  private let catalog = Catalog([.card(NoticeModule.self)])

  @Test func onlyAnswersInThisTalkOfferTheAction() {
    func offers(_ message: MessageRecord, earlier: Bool = false) -> Bool {
      MessageOffer.on(message, isEarlier: earlier).contains(.secondOpinion)
    }
    #expect(offers(answer))
    #expect(!offers(answer, earlier: true))
    var other = answer
    other.role = .owner
    #expect(!offers(other))
    other.role = .peer
    #expect(!offers(other))
    other = answer
    other.runId = nil
    #expect(!offers(other))
    other = answer
    other.blocks = []
    #expect(!offers(other))
    other = answer
    other.beside = true
    #expect(!offers(other))
  }

  @Test func visibilityAndAnOutstandingRequestGateTheTap() {
    var content = ThreadContent()
    #expect(!SecondOpinion.available(in: content, for: answer, on: "dev_one"))
    content.thread = ThreadRecord(
      id: answer.threadId, bot: "poppy", space: "personal", title: "Trip", sessionNo: 1,
      labels: Labels(spaces: [], private: true, untrusted: false, privateSources: []),
      privateTo: "dev_one", createdAt: 0)
    #expect(SecondOpinion.available(in: content, for: answer, on: "dev_one"))
    #expect(!SecondOpinion.available(in: content, for: answer, on: "dev_two"))
    content.cards = [asking]
    #expect(!SecondOpinion.available(in: content, for: answer, on: "dev_one"))
    content.cards[0].state = .resolved
    #expect(SecondOpinion.available(in: content, for: answer, on: "dev_one"))
  }

  @Test func asksByIdOnlyAndReadsTheReturnedCard() async throws {
    let host = HarnessHost()
    host.answer = .object(["cardId": .string("crd_result")])
    let result = try await SecondOpinion.ask(answer, on: host)
    #expect(result.cardId == "crd_result")
    let ask = Mutation(
      kind: .other, route: "POST /messages/msg_answer/second-opinion", threadId: "thr_here")
    #expect(host.sentNow == [ask])
    #expect(host.queued.isEmpty)
    host.answer = .object([:])
    await #expect(throws: (any Error).self) { try await SecondOpinion.ask(answer, on: host) }
  }

  @Test func aComparisonBelongsToOneCompletedRequest() {
    var done = Samples().card(
      Samples.notice("Finished.", code: "second_opinion_over", []), id: "crd_02", state: .resolved)
    done.runId = answer.runId
    var result = Samples().card(
      .view(ViewCard(viewId: "vw_both", rev: 1)), id: "crd_03", by: .engine)
    result.runId = answer.runId
    var earlier = result
    earlier.id = "crd_01"
    var later = done
    later.id = "crd_04"
    var another = result
    another.id = "crd_05"
    let cards = [earlier, done, result, later, another]
    #expect(SecondOpinion.comparison(for: done, in: cards) == result)
    #expect(SecondOpinion.comparison(for: later, in: cards) == another)
    #expect(SecondOpinion.comparison(for: done, in: [earlier, done, later, another]) == nil)

    var wrong = result
    wrong.createdBy = .bot
    #expect(SecondOpinion.comparison(for: done, in: [done, wrong]) == nil)
    wrong = result
    wrong.threadId = "thr_elsewhere"
    #expect(SecondOpinion.comparison(for: done, in: [done, wrong]) == nil)
    wrong = result
    wrong.runId = "run_other"
    #expect(SecondOpinion.comparison(for: done, in: [done, wrong]) == nil)
    done.resolvedBy = "dev_one"
    #expect(SecondOpinion.comparison(for: done, in: [done, result]) == nil)
    done.resolvedBy = nil
    done.body = Samples.notice("Nobody was asked.", code: "second_opinion_over", [.ack])
    #expect(SecondOpinion.comparison(for: done, in: [done, result]) == nil)
  }

  @Test func cannotStartWhileOfflineOrPaused() async {
    let host = HarnessHost()
    for link in [LinkState.noInternet, .paused, .connecting, .notVerified] {
      host.link = link
      await #expect(throws: TransportError.hostSilent) {
        try await SecondOpinion.ask(answer, on: host)
      }
    }
    #expect(host.tries == 0 && host.queued.isEmpty)
  }

  @Test func undoGoesAtOnceAndOnlyTheNoticeSaysWhatHappened() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let undo = try #require(catalog.actions(asking, CardStatus()).first)
    await stage.perform(undo.effect, card: asking)
    let stop = Mutation(
      kind: .cancel, route: "POST /cards/\(asking.id)/answer",
      body: ["answer": .object(["action": .string("undo")])],
      threadId: asking.threadId, cardId: asking.id)
    #expect(host.sentNow == [stop])
    #expect(host.queued.isEmpty && stage.done == nil && stage.problem == nil)
    let ordinary = Samples().card(Samples.notice("Changed.", code: "files_changed", [.undo]))
    let regular = try #require(catalog.actions(ordinary, CardStatus()).first)
    await stage.perform(regular.effect, card: ordinary)
    #expect(host.queued.first?.kind == .answer)
  }

  @Test func aStaleUndoNeverClaimsSuccessOrWaitsForReconnect() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: catalog)
    let undo = try #require(catalog.actions(asking, CardStatus()).first)
    for state in [CardState.open, .expired, .resolved] {
      host.link = state == .open ? .noInternet : .live
      var card = asking
      card.state = state
      let status = CardStatus(state: state, link: host.link)
      #expect(catalog.actions(card, status).isEmpty)
      let words = Words.status(card, status, thisDevice: nil)
      if state == .open { #expect(words?.contains("may still go ahead") == true) }
      if state == .expired { #expect(words?.contains("has passed") == true) }
      stage.problem = nil
      await stage.perform(undo.effect, card: card)
      #expect(stage.problem != nil && stage.done == nil)
    }
    #expect(host.tries == 0 && host.queued.isEmpty)
  }
}
