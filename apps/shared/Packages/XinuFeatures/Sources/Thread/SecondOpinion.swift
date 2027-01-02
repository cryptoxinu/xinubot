import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

enum SecondOpinion {
  static let route = "POST /messages/{id}/second-opinion"

  /// The daemon checks the owner, model and budget again. Only it knows who can be asked.
  static func available(
    in content: ThreadContent, for message: MessageRecord, on device: DeviceId
  ) -> Bool {
    guard message.role == .bot, let run = message.runId,
      let thread = content.thread, thread.id == message.threadId,
      thread.privateTo == nil || thread.privateTo == device
    else { return false }
    if let current = content.run, current.id == run, current.state != .succeeded { return false }
    return !content.cards.contains { $0.state == .open && $0.isSecondOpinion }
  }

  /// The daemon creates a separate view before it resolves the notice. Cards are in creation
  /// order. Asking about the same answer twice reuses the run, but starts a new pair of cards.
  static func comparison(for card: CardRecord, in cards: [CardRecord]) -> CardRecord? {
    guard isFinished(card), let run = card.runId,
      let start = cards.firstIndex(of: card)
    else { return nil }
    for next in cards.dropFirst(start + 1)
    where next.threadId == card.threadId && next.runId == run && next.createdBy == .engine {
      if next.isSecondOpinion || isFinished(next) { return nil }
      if case .view = next.body { return next.state == .open ? next : nil }
    }
    return nil
  }

  private static func isFinished(_ card: CardRecord) -> Bool {
    guard card.createdBy == .engine, card.state == .resolved, card.resolvedBy == nil,
      case .notice(let notice) = card.body
    else { return false }
    return notice.code == "second_opinion_over" && notice.actions.isEmpty
  }

  /// The returned card can also explain why nobody was asked. Never send the words of the answer.
  @MainActor static func ask(
    _ message: MessageRecord, on host: any StageHost
  ) async throws -> SecondOpinionAsked {
    guard host.link == .live else { throw TransportError.hostSilent }
    let result = try await host.now(
      Mutation(
        kind: .other, route: "POST /messages/\(message.id)/second-opinion",
        threadId: message.threadId))
    return try JSONDecoder().decode(SecondOpinionAsked.self, from: JSONEncoder().encode(result))
  }
}

extension Stage {
  /// The Mac takes the card off the stage before its panel appears. Pass the IDs on
  /// so both shells know which notice can still be on its way.
  private final class ExpectedOpinion {
    var card: CardId?
    var thread: ThreadId?
  }

  private var expectedOpinion: ExpectedOpinion {
    lasting("secondOpinion") { ExpectedOpinion() }
  }

  func openOpinion(_ card: CardId, in thread: ThreadId) {
    let expected = expectedOpinion
    (expected.card, expected.thread) = (card, thread)
    open(card, in: thread)
  }

  func takeOpinion(_ card: CardId, in thread: ThreadId) -> Bool {
    let expected = expectedOpinion
    guard expected.card == card, expected.thread == thread else { return false }
    (expected.card, expected.thread) = (nil, nil)
    return true
  }
}

struct CompareAnswers: View {
  let notice: CardRecord
  let model: ThreadModel
  let stage: Stage

  init?(notice: CardRecord, model: ThreadModel, stage: Stage) {
    self.notice = notice
    self.model = model
    self.stage = stage
    guard comparison != nil else { return nil }
  }

  var body: some View {
    Pill("Compare answers", id: "secondOpinion.compare", action: open)
  }

  private var comparison: CardRecord? {
    SecondOpinion.comparison(for: notice, in: model.content.cards)
  }

  func open() {
    guard let comparison, stage.signing == nil else { return }
    if stage.opened == notice.id { stage.open(nil) }
    stage.open(comparison)
  }
}
