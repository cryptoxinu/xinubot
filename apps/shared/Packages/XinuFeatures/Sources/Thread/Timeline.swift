import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// One row of a thread.
enum TimelineRow: Equatable, Identifiable {
  /// A pause in the talk: the day, or the hour.
  case moment(Millis)
  /// The thread goes on from another one: what stands above was said there.
  case goesOn
  case message(MessageRecord)
  /// What an event says about the message above it.
  case line(MessageId, Int, MessageLine)
  /// The owner asked it beside the work of the talk, which does not read it.
  case beside(MessageId)
  /// Which question the message below answers. Empty when that one is further up than what is here.
  case asked(MessageId, String)
  /// The owner had ordered the act that the row above tells of.
  case ordered(OwnersOrder)
  /// Which model answered, and why, under the last message of its run.
  case answered(MessageId, AnsweredBy)
  /// The pages that a bot's message names, as cards. Nothing stands there until the host has given some.
  case links(MessageRecord)
  case card(CardRecord)
  /// All parts of long work in one row.
  case work(LongWork)
  /// Pictures that a bot sent one after the other. They stand beside each other, as in one message.
  case pictures([CardRecord])
  /// A message on this device that the daemon has not put into the thread yet.
  case waiting(OutboxItem)
  /// The run ended in a way that the owner should know.
  case ended(RunStatus)

  /// The line of a day or an hour stands by what comes before it, so it can go when older messages come.
  var isMoment: Bool { if case .moment = self { true } else { false } }

  var id: String {
    switch self {
    case .moment(let at): "at \(at)"
    case .goesOn: "goes on from"
    // The same id before and after the daemon took it, so the bubble stays where it is.
    case .message(let message): message.clientOpId ?? message.id
    case .line(let message, let n, _): "line \(n) \(message)"
    case .beside(let message): "beside \(message)"
    case .asked(let message, _): "asked \(message)"
    case .ordered(let order): "ordered \(order.action)"
    case .answered(let message, _): "answered \(message)"
    case .links(let message): "links \(message.id)"
    case .card(let card): card.id
    case .work(let work): "work \(work.run)"
    case .pictures(let cards): cards.first?.id ?? ""
    case .waiting(let item): item.id
    case .ended(let run): run.id
    }
  }
}

/// A row with the space above it.
struct TimelineItem: Equatable, Identifiable {
  let row: TimelineRow
  let space: CGFloat
  /// A line stands below the bubble that it is about, on the owner's side or on the bot's.
  var isOwners = false
  var id: String { row.id }

  /// The live words when they belong to this row.
  @MainActor func own(_ live: LiveText?) -> LiveText? {
    if let live, case .message(let message) = row, message.id == live.id { live } else { nil }
  }
}

enum Timeline {
  /// Things of one sender stand close together. Another one, or a line of the app, gets more room.
  static func spaced(_ rows: [TimelineRow]) -> [TimelineItem] {
    var last: Side?
    var isBelowAsked = false
    return rows.map { row in
      defer { if case .asked = row { isBelowAsked = true } else { isBelowAsked = false } }
      if case .beside = row { return TimelineItem(row: row, space: Space.tight, isOwners: true) }
      // It belongs to the message above it, and what comes next follows that message.
      switch row {
      case .line, .ordered:
        return TimelineItem(row: row, space: Space.tight, isOwners: last == .owner)
      default: break
      }
      if case .answered = row { return TimelineItem(row: row, space: Space.tight) }
      // It brings its own space when it has cards.
      if case .links = row { return TimelineItem(row: row, space: 0) }
      let side = side(row)
      defer { last = side }
      let space = isBelowAsked ? Space.tight : last.map { space(after: $0, before: side) } ?? 0
      // A card belongs to the words above it, whoever said them.
      switch row {
      case .card, .pictures:
        return TimelineItem(
          row: row, space: Compat.isPhone ? min(space, Space.sender) : max(space, Space.s))
      default: return TimelineItem(row: row, space: space)
      }
    }
  }

  enum Side { case owner, bot, app }

  static func space(after last: Side, before next: Side) -> CGFloat {
    if next == .app { return Space.card + Space.sender }
    if last == .app { return Space.m + Space.sender }
    return last == next ? Space.sender : Space.turn
  }

  static func side(_ row: TimelineRow) -> Side {
    switch row {
    case .moment, .goesOn, .ended, .line, .ordered, .answered, .beside: .app
    case .card, .pictures, .work, .asked, .links: .bot
    case .waiting: .owner
    case .message(let message):
      switch message.role {
      case .owner: .owner
      case .bot, .peer: .bot
      default: .app
      }
    }
  }

  private static let pause: Millis = 60 * 60 * 1000

  static func rows(
    _ content: ThreadContent, lines: [MessageId: [MessageLine]] = [:]
  ) -> [TimelineRow] {
    let named = Set(content.messages.flatMap(cardIds))
    let cards = Dictionary(content.cards.map { ($0.id, $0) }) { $1 }
    var loose = content.cards.filter { !named.contains($0.id) }[...]
    let going = content.run.flatMap { $0.isActive ? $0.id : nil }
    let answered = AnsweredLine.shown(in: content.messages, during: going)
    var rows: [TimelineRow] = []
    var last: Millis?
    var works = LongWork.all(in: content)[...]
    // What long work wrote down for itself is no part of the talk. Its row says how far it is.
    let said = content.all.filter { !isCheckpoint($0) }
    func addWorks(before next: Millis) {
      while let work = works.first, work.startedAt < next {
        rows.append(.work(work))
        works.removeFirst()
      }
    }
    let mark = goesOn(content) ? content.earlier.filter { !isCheckpoint($0) }.count : nil
    addWorks(before: said.first?.createdAt ?? .max)
    for (index, message) in said.enumerated() {
      if index == mark { rows.append(.goesOn) }
      while let card = loose.first, order(card.id) < order(message.id) {
        rows.append(.card(card))
        loose.removeFirst()
      }
      if last.map({ message.createdAt - $0 > pause }) ?? true {
        rows.append(.moment(message.createdAt))
      }
      if message.blocks.contains(where: { if case .card = $0 { false } else { true } }) {
        if let asked = message.asked, message.role == .peer,
          said[..<index].last(where: { $0.role != .system })?.id != asked
        {
          let question = said.first { $0.id == asked }
          rows.append(.asked(message.id, question.map { inShort($0.words) } ?? ""))
        }
        rows.append(.message(message))
        if message.beside == true { rows.append(.beside(message.id)) }
      }
      rows += (lines[message.id] ?? []).enumerated().map { .line(message.id, $0, $1) }
      if let answered = answered[message.id] { rows.append(.answered(message.id, answered)) }
      if MessagePages.areNamed(in: message) { rows.append(.links(message)) }
      rows += cardIds(message).compactMap { cards[$0].map(TimelineRow.card) }
      last = message.createdAt
      // Below the message that it began with, and above the cards that came later.
      addWorks(before: index + 1 < said.count ? said[index + 1].createdAt : .max)
    }
    if mark == said.count { rows.append(.goesOn) }
    rows += loose.map(TimelineRow.card)
    if let run = content.run, saysEnd(run) { rows.append(.ended(run)) }
    let known = Set(content.messages.compactMap(\.clientOpId))
    rows += content.outbox.filter { $0.mutation.kind == .message && !known.contains($0.id) }
      .map(TimelineRow.waiting)
    return beside(withOrders(rows, content))
  }

  /// Each act that the owner had ordered says so once, where the talk tells of it.
  private static func withOrders(
    _ rows: [TimelineRow], _ content: ThreadContent
  ) -> [TimelineRow] {
    var below: [Int: [OwnersOrder]] = [:]
    for order in content.orders {
      guard let place = place(of: order, in: rows, content) else { continue }
      // One message can order several things, and one line is enough for them.
      let isSaid = below[place, default: []].contains { $0.message?.id == order.message?.id }
      if !isSaid { below[place, default: []].append(order) }
    }
    guard !below.isEmpty else { return rows }
    var all: [TimelineRow] = []
    for (index, row) in rows.enumerated() {
      all.append(row)
      all += (below[index] ?? []).map(TimelineRow.ordered)
    }
    return all
  }

  /// The card of the act, or else the first words of the bot after it. Nil while those are still to come, so that the
  /// line does not move, and when the act lies further up than what is here.
  private static func place(
    of order: OwnersOrder, in rows: [TimelineRow], _ content: ThreadContent
  ) -> Int? {
    let card = rows.lastIndex {
      if case .card(let card) = $0 { action(of: card, content) == order.action } else { false }
    }
    if let card { return card }
    guard let first = content.all.first, first.createdAt <= order.at else { return nil }
    var last: Int?
    for (index, row) in rows.enumerated() {
      guard case .message(let message) = row else { continue }
      if message.createdAt < order.at {
        last = index
      } else if message.role == .bot {
        return index
      } else if message.role == .owner {
        return last
      }
    }
    return content.run?.isActive == true ? nil : last
  }

  /// The first words of a question, in one line.
  private static func inShort(_ words: String) -> String {
    let line = words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return line.count > 120 ? line.prefix(119) + "…" : line
  }

  /// Puts the pictures that follow each other into one row.
  private static func beside(_ rows: [TimelineRow]) -> [TimelineRow] {
    rows.reduce(into: []) { all, row in
      guard case .card(let card) = row, isPicture(card) else { return all.append(row) }
      switch all.last {
      case .card(let before) where isPicture(before):
        all[all.count - 1] = .pictures([before, card])
      case .pictures(let before): all[all.count - 1] = .pictures(before + [card])
      default: all.append(row)
      }
    }
  }
  private static func isPicture(_ card: CardRecord) -> Bool {
    if case .file(let file) = card.body { ShownFile(file).isPicture } else { false }
  }

  private static func isCheckpoint(_ message: MessageRecord) -> Bool {
    message.blocks.contains {
      if case .text(let text) = $0 { text.checkpoint == true } else { false }
    }
  }

  /// Whether the place where a thread goes on from another one is among what is shown, and not further up.
  static func goesOn(_ content: ThreadContent) -> Bool {
    content.thread?.forkedFrom != nil && !(content.more && content.earlier.isEmpty)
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
    var status = CardStatus(
      state: card.state, outbox: item?.state, held: item?.held?.id,
      heldWords: item?.held?.answer(to: card), link: link, draft: draft?.state,
      action: action(of: card, content).flatMap { content.actions[$0] }, refusal: item?.lastError,
      saidNo: item?.mutation.kind == .denial && item?.lastError == .conflict,
      canApprove: canApprove, now: now)
    if case .draft = card.body, let item, item.state == .refused, item.mutation.kind == .answer,
      case .object(let answer)? = item.mutation.body["answer"], answer["action"] == .string("edit")
    {
      status.refusedEdit = item
    }
    return status
  }

  private static func action(of card: CardRecord, _ content: ThreadContent) -> ActionId? {
    switch card.body {
    case .approval(let body): body.actionId
    case .draft(let body):
      content.drafts.first { $0.cardId == card.id }?.actionId ?? body.actionId
    default: nil
    }
  }
}

extension OutboxItem {
  /// Itself when only the owner can send it now.
  var held: OutboxItem? { state == .held ? self : nil }

  /// Only a whole answer to this question. Other cards can have a field named "text" too.
  fileprivate func answer(to card: CardRecord) -> String? {
    guard case .question = card.body, card.state == .open, mutation.kind == .answer,
      mutation.route == "POST /cards/\(card.id)/answer", mutation.threadId == card.threadId,
      mutation.body.keys.allSatisfy({ $0 == "answer" || $0 == "clientOpId" }),
      case .object(let answer)? = mutation.body["answer"], answer.count == 1,
      case .string(let words)? = answer["option"] ?? answer["text"]
    else { return nil }
    return words
  }
}
