import Testing
import XinuCardsTesting
import XinuProtocol

@testable import XinuCards
@testable import XinuFeatures

/// The card on which a bot asks to do something in a better way (rules 33 and 34 of L27).
@MainActor @Suite struct ProposedTaskTests {
  private func shown(_ body: CardRecord.Body) throws -> ProposalCard {
    guard case .proposal(let card) = body else { throw WrongBody() }
    return card
  }

  @Test func itIsKeptOrNot() throws {
    let status = CardStatus(state: .open, outbox: nil, held: nil, now: .now)
    let card = try shown(Samples.betterWay())
    let actions = ProposalModule.actions(card, status)
    #expect(actions.map(\.id) == ["keep", "drop"])
    #expect(
      actions.map { String(localized: $0.title) } == ["Use the new way", "Leave as it was"])
    // "Keep" would say the opposite of what happens then.
    let off = try shown(Samples.betterWay(becomes: .off))
    #expect(
      ProposalModule.actions(off, status).map { String(localized: $0.title) }
        == ["Stop using it", "Keep using it"])
    let new = try shown(Samples.betterWay(becomes: .new))
    #expect(
      ProposalModule.actions(new, status).map { String(localized: $0.title) }
        == ["Keep", "Decline"])
  }

  @Test func everyChangeStandsInTheThreadAndTheRestBehindShowAll() throws {
    let task = try #require(try shown(Samples.betterWay()).task)
    #expect(
      ProposedTaskWords.news(task).map(\.text)
        == ["Archive the newsletters.", "Ask before you archive a newsletter."])
    #expect(ProposedTaskWords.hasMore(task))
    let new = try #require(try shown(Samples.betterWay(becomes: .new)).task)
    #expect(
      ProposedTaskWords.news(new).map(\.text)
        == ["Look at what came in since yesterday.", "Ask before you archive a newsletter."],
      "of a new one nothing is left out")
    #expect(!ProposedTaskWords.needsExactText(task))
  }

  @Test func whatCameFromElsewhereAndWhatComesAlongIsSaid() throws {
    let plain = try #require(try shown(Samples.betterWay()).task)
    #expect(ProposedTaskWords.notes(plain).isEmpty)
    let program = ProposedProgram(path: "scripts/sort.sh", trial: .ended, exitCode: 0)
    let task = try #require(
      try shown(Samples.betterWay(pasted: ["A web page"], programs: [program])).task)
    #expect(ProposedTaskWords.notes(task).map(\.id) == ["from", "program"])
    #expect(ProposedTaskWords.needsExactText(task), "a program is read as it is")
    let failed = ProposedProgram(path: "a.sh", trial: .ended, exitCode: 3)
    #expect(
      String(localized: ProposedTaskWords.trial(failed)) == "which ended with an error in a trial")
  }
}
