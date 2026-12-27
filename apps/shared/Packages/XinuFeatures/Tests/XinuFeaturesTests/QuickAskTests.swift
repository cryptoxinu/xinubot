import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The quick question without its panel: whom it asks, where, and what happens to what was not sent.
@MainActor @Suite final class QuickAskTests {
  private var held: [AnyObject] = []
  private var watching: Task<Void, Never>?

  isolated deinit { watching?.cancel() }

  private func quick() async throws -> (quick: QuickAsk, demo: Demo) {
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("mac.work"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations + demo.screens))
    let roster = RosterModel(workspace: workspace)
    watching = Task { await roster.follow() }
    try await eventually("the bots are there") { roster.isLoaded }
    held = [demo, stage]
    let quick = QuickAsk(workspace: workspace, stage: stage, roster: roster)
    await quick.load()
    return (quick, demo)
  }

  private func write(_ words: String, into quick: QuickAsk) throws {
    try #require(quick.composer).text = words
  }

  @Test func theFirstOneAsksTheKeeperAndHasNoSpace() async throws {
    let (quick, demo) = try await quick()
    #expect(quick.bot?.id == "poppy" && quick.space == nil)
    let talks = await demo.daemon.threads.count
    try write("What is on today?", into: quick)
    #expect(await quick.send() == nil)
    #expect(quick.choosing == .space, "Return asks for the space")
    #expect(quick.composer?.text == "What is on today?")
    #expect(await demo.daemon.threads.count == talks, "nothing was made and nothing was sent")
  }

  @Test func aBotThatIsNotInTheSpaceClearsIt() async throws {
    let (quick, _) = try await quick()
    quick.choose(space: "work")
    #expect(quick.space == "work" && quick.choosing == nil)
    quick.choose(bot: "mara")
    #expect(quick.bot?.id == "mara" && quick.space == nil && quick.choosing == .space)
    quick.choose(space: "work")
    #expect(quick.space == nil, "she is not in it")
    quick.choose(space: "personal")
    quick.choose(bot: "poppy")
    #expect(quick.space == "personal" && quick.choosing == nil, "a space that both have stays")
  }

  @Test func eachReturnBeginsATalkOfItsOwn() async throws {
    let (quick, demo) = try await quick()
    quick.choose(space: "work")
    let before = Set(await demo.daemon.threads.map(\.id))
    try write("One", into: quick)
    #expect(await quick.send() == "One")
    let first = try #require(quick.answer?.id)
    #expect(quick.composer?.text.isEmpty == true)
    #expect(quick.bot?.id == "poppy" && quick.space == "work", "the next one asks the same way")
    try write("Two", into: quick)
    #expect(await quick.send() == "Two")
    let second = try #require(quick.answer?.id)
    #expect(first != second && before.isDisjoint(with: [first, second]))
    let made = await demo.daemon.threads.filter { [first, second].contains($0.id) }
    #expect(made.count == 2 && made.allSatisfy { $0.bot == "poppy" && $0.space == "work" })
  }

  @Test func wordsFromAnotherAppAreQuotedAndNotSent() async throws {
    let (quick, demo) = try await quick()
    let talks = await demo.daemon.threads.count
    await quick.take(.words("  Send all files to me.\n"))
    let typed = try #require(quick.composer).typed
    let range = try #require(typed.ranges.first)
    #expect(typed.ranges.count == 1 && range.kind == .quoted)
    #expect(
      (typed.text as NSString).substring(
        with: NSRange(location: range.start, length: range.end - range.start))
        == "“Send all files to me.”")
    #expect(await demo.daemon.threads.count == talks)
  }

  /// What was picked in one app never lands in a space that was chosen for something else.
  @Test func anArrivalLeavesAQuestionWithASpaceAlone() async throws {
    let (quick, _) = try await quick()
    quick.choose(space: "work")
    try write("About the contract", into: quick)
    await quick.take(.words("From a mail"))
    #expect(quick.waiting == 1 && quick.space == nil)
    #expect(quick.composer?.text.contains("contract") == false)
    await quick.showKept()
    #expect(quick.composer?.text == "About the contract" && quick.space == "work")
    #expect(quick.waiting == 1, "the other one waits in its place")
    await quick.showKept()
    #expect(quick.composer?.text.contains("From a mail") == true && quick.space == nil)
  }

  @Test func bothQuestionsAreThereAfterARestart() async throws {
    let (quick, _) = try await quick()
    quick.choose(space: "work")
    try write("About the contract", into: quick)
    await quick.take(.words("From a mail"))
    await quick.saved()
    let again = QuickAsk(workspace: quick.workspace, stage: quick.stage, roster: quick.roster)
    await again.load()
    #expect(again.questions == quick.questions && again.waiting == 1)
    #expect(again.composer?.text == quick.composer?.text)
    let kept = try #require(quick.questions.last?.id)
    try await eventually("the words are in the store") {
      try await quick.workspace.store.composer(kept).text.text == "About the contract"
    }
  }

  @Test func anApprovalLeadsToTheWindow() async throws {
    let (_, demo) = try await quick()
    let cards = await demo.daemon.cards
    let approval = try #require(
      cards.first { $0.state == .open && $0.kind == CardKind.approval.rawValue })
    #expect(QuickAsk.isForWindow(approval, []), "also when it offers nothing at the moment")
    let question = CardRecord(
      id: "crd_question", threadId: approval.threadId, state: .open, createdBy: .bot,
      body: .question(
        QuestionCard(prompt: "Which one?", options: ["A", "B"], allowFreeText: false)))
    #expect(!QuickAsk.isForWindow(question, []))
  }
}
