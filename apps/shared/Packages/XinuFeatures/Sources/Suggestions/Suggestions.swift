import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// Everything that holds only once the owner said yes, also what no talk shows. An answer is sent when the time to take
/// it back is over. Until then nothing but this process knows of it: when the app closes first, the thing stays open.
@MainActor @Observable
public final class Suggestions {
  struct Decided {
    let answer: ProposalAnswer
    fileprivate let task: Task<Void, Never>
  }

  private(set) var all: [ProposalRecord] = [] {
    didSet { byId = Dictionary(all.map { ($0.id, $0) }) { first, _ in first } }
  }
  private var byId: [ProposalId: ProposalRecord] = [:]
  private(set) var isLoaded = false
  private(set) var problem: String?
  /// Answered here a moment ago, and not sent yet.
  private(set) var decided: [ProposalId: Decided] = [:]
  /// What is believed now, of those that stand against it.
  private(set) var known: [ProposalId: String] = [:]
  /// The daemon said that these take a signature.
  private var refused: Set<ProposalId> = []
  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let wait: @Sendable () async -> Void
  static let undo: Duration = .seconds(10)

  /// `wait`: how long an answer can be taken back.
  init(
    workspace: Workspace,
    wait: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: Suggestions.undo) }
  ) {
    self.workspace = workspace
    self.wait = wait
  }

  func load() async {
    do {
      // Pages come in id order. Keep that order for ties, including older servers with no count.
      let proposals = try await workspace.openProposals()
      all = proposals.sorted { Self.wanted($0) > Self.wanted($1) }
      isLoaded = true
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  static func wanted(_ proposal: ProposalRecord) -> Int64 {
    guard case .integer(let count)? = SuggestionWords.source(proposal, "wantedCount") else {
      return 0
    }
    return max(0, count)
  }

  /// The inbox and the list take their choices only from a proposal card made by the engine.
  static func shown(_ card: CardRecord) -> ProposalCard? {
    guard card.createdBy == .engine, card.state == .open, case .proposal(let body) = card.body
    else { return nil }
    return body
  }

  /// Those that wait in the list alone.
  func alone(beside cards: [CardRecord]) -> [ProposalRecord] {
    let shown = Dictionary(grouping: cards.compactMap(Self.shown), by: \.proposalId)
    return all.filter { proposal in
      shown[proposal.id]?.contains { $0.diff == proposal.diff } != true
    }
  }

  /// Even a card with its own actions needs the source of the exact change it shows.
  func match(_ card: CardRecord) -> ProposalRecord? {
    guard let body = Self.shown(card), let proposal = byId[body.proposalId],
      proposal.diff == body.diff
    else { return nil }
    return proposal
  }

  /// Full access and individual rows have choices of their own on the card.
  func record(of card: CardRecord) -> ProposalRecord? {
    guard case .proposal(let body) = card.body, body.fullAccess != true, body.items == nil,
      body.metricRev == nil, let proposal = match(card), !proposal.isCompanyFigure
    else { return nil }
    return proposal
  }

  /// What runs later without another question, and what the daemon would not take otherwise.
  func isSigned(_ proposal: ProposalRecord) -> Bool {
    refused.contains(proposal.id)
      || [.automation, .bot, .recipe, .extension].contains(proposal.kind)
  }

  /// A fact that stands against another one is asked about first: the daemon then says what is believed now.
  func needsLook(_ proposal: ProposalRecord) -> Bool {
    proposal.contradicts != nil && known[proposal.id] == nil
  }

  func look(at proposal: ProposalRecord, _ answer: ProposalAnswer, on stage: Stage) async {
    await send(proposal, answer, on: stage)
  }

  // MARK: Answers

  func decide(_ proposal: ProposalRecord, _ answer: ProposalAnswer, on stage: Stage) {
    guard !proposal.isCompanyFigure else { return }
    decided[proposal.id]?.task.cancel()
    decided[proposal.id] = Decided(
      answer: answer,
      task: Task {
        await wait()
        if !Task.isCancelled { await send(proposal, answer, on: stage) }
      })
  }

  func takeBack(_ proposal: ProposalId) {
    decided.removeValue(forKey: proposal)?.task.cancel()
  }

  private func send(_ proposal: ProposalRecord, _ answer: ProposalAnswer, on stage: Stage) async {
    guard !proposal.isCompanyFigure else { return }
    do {
      switch try await workspace.answer(proposal.id, answer) {
      case .done: remove(proposal.id)
      case .restWaits:
        remove(proposal.id)
        stage.problem = SuggestionWords.restWaits
      case .needsSignature: refused.insert(proposal.id)
      case .contradicts(let now): known[proposal.id] = now
      }
    } catch { stage.problem = Words.problem(error) }
    decided[proposal.id] = nil
  }

  private func remove(_ id: ProposalId) {
    all.removeAll { $0.id == id }
    known[id] = nil
  }
}
