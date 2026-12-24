import Foundation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// One row of a thread.
enum TimelineRow: Equatable, Identifiable {
  /// A pause in the talk: the day, or the hour.
  case moment(Millis)
  case message(MessageRecord, startsTurn: Bool)
  /// What an event says about the message above it.
  case line(MessageId, Int, MessageLine)
  case card(CardRecord)
  /// A message on this device that the daemon has not put into the thread yet.
  case waiting(OutboxItem)
  /// The run ended in a way that the owner should know.
  case ended(RunStatus)

  var id: String {
    switch self {
    case .moment(let at): "at \(at)"
    // The same id before and after the daemon took it, so the bubble stays where it is.
    case .message(let message, _): message.clientOpId ?? message.id
    case .line(let message, let n, _): "line \(n) \(message)"
    case .card(let card): card.id
    case .waiting(let item): item.id
    case .ended(let run): run.id
    }
  }
}

enum Timeline {
  private static let pause: Millis = 60 * 60 * 1000

  static func rows(
    _ content: ThreadContent, lines: [MessageId: [MessageLine]] = [:]
  ) -> [TimelineRow] {
    let named = Set(content.messages.flatMap(cardIds))
    let cards = Dictionary(content.cards.map { ($0.id, $0) }) { $1 }
    var loose = content.cards.filter { !named.contains($0.id) }[...]
    var rows: [TimelineRow] = []
    var last: (at: Millis, role: MessageRecord.Role)?
    for message in content.messages {
      while let card = loose.first, order(card.id) < order(message.id) {
        rows.append(.card(card))
        loose.removeFirst()
      }
      if last.map({ message.createdAt - $0.at > pause }) ?? true {
        rows.append(.moment(message.createdAt))
        last = nil
      }
      if message.blocks.contains(where: { if case .card = $0 { false } else { true } }) {
        rows.append(.message(message, startsTurn: last?.role != message.role))
      }
      rows += (lines[message.id] ?? []).enumerated().map { .line(message.id, $0, $1) }
      rows += cardIds(message).compactMap { cards[$0].map(TimelineRow.card) }
      last = (message.createdAt, message.role)
    }
    rows += loose.map(TimelineRow.card)
    if let run = content.run, saysEnd(run) { rows.append(.ended(run)) }
    let known = Set(content.messages.compactMap(\.clientOpId))
    rows += content.outbox.filter { $0.mutation.kind == .message && !known.contains($0.id) }
      .map(TimelineRow.waiting)
    return rows
  }

  private static func saysEnd(_ run: RunStatus) -> Bool {
    switch run.state {
    case .failed, .cancelled, .outOfBudget, .outcomeUnknown: true
    default: false
    }
  }

  private static func cardIds(_ message: MessageRecord) -> [CardId] {
    message.blocks.compactMap { if case .card(let block) = $0 { block.cardId } else { nil } }
  }

  /// Ids of every kind sort by the time they were made after their prefix.
  private static func order(_ id: String) -> Substring {
    id.split(separator: "_", maxSplits: 1).last ?? ""
  }

  static func status(
    of card: CardRecord, _ content: ThreadContent, link: LinkState, canApprove: Bool, now: Date
  ) -> CardStatus {
    let draft = content.drafts.first { $0.cardId == card.id }
    let item = content.outbox.last { $0.mutation.cardId == card.id && $0.mutation.kind != .seen }
    let action: ActionId? =
      switch card.body {
      case .approval(let body): body.actionId
      case .draft(let body): draft?.actionId ?? body.actionId
      default: nil
      }
    return CardStatus(
      state: card.state, outbox: item?.state, held: item?.state == .held ? item?.id : nil,
      link: link, draft: draft?.state,
      action: action.flatMap { content.actions[$0] }, refusal: item?.lastError,
      canApprove: canApprove, now: now)
  }
}
