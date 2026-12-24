import XinuProtocol

/// The rows of one group as they stand in a place, and the line for what the place does not show.
struct KitPart {
  struct Row {
    /// Which row of the block it is.
    let index: Int
    /// Which it is in the order that stands now, from 1.
    let number: Int
  }

  let name: String?
  let rows: [Row]
  let count: Int
  let more: String?
}

extension KitModel {
  /// A piece of work is followed step by step, so its card shows more of them than of any other rows.
  private static func rowsInCard(_ block: Block) -> Int {
    if case .list(let list) = block, list.lead == .state { return Rules.Card.rows * 2 }
    return Rules.Card.rows
  }

  /// Sorted, filtered, shuffled and, in a card, cut.
  func parts(of block: Block, in form: KitForm, _ clock: Clock) -> [KitPart] {
    let order = Rules.standing(view, block, state: state)
    let numbers = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1.index, $0 + 1) })
    let limit = form == .card ? Self.rowsInCard(block) : .max
    return Rules.cut(view, block, state: state, limit: limit, now: clock.written).map { group in
      KitPart(
        name: group.group.isEmpty ? nil : group.group,
        rows: group.rows.map { KitPart.Row(index: $0, number: numbers[$0] ?? $0 + 1) },
        count: group.rows.count + (group.more?.count ?? 0), more: group.line)
    }
  }
}
