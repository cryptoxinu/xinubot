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
  /// Without a row that is a total of others, as everything that is counted here.
  let count: Int
  let more: String?
  /// The totals at its end stand below the line for what is not shown.
  let rowsBelowMore: Int
}

extension KitModel {
  /// A piece of work is followed step by step, so its card shows more of them than of any other rows.
  private static func rowsInCard(_ block: Block) -> Int {
    if case .list(let list) = block, list.lead == .state { return Rules.Card.rows * 2 }
    return Rules.Card.rows
  }

  /// The view with these rows in it, also where they are the words of a drawing.
  private func holding(_ block: Block) -> KitView {
    guard case .list = block, view.block(block.id)?.asList != nil else { return view }
    var view = view
    view.blocks = view.blocks.map { $0.id == block.id ? block : $0 }
    return view
  }

  /// The rows that a card has room for. What happens at a time is never shown with a hole: the next ones stand in the
  /// order of the day, also where one after them is the one that matters.
  private func cut(_ block: Block, _ clock: Clock) -> [CutGroup] {
    var (view, state) = (holding(block), ruling)
    switch block {
    case .calendar(let calendar) where calendar.kind == .day:
      state[Rules.key(block.id, .sort)] = .string("at")
      view.blocks = view.blocks.map(\.withoutPicks)
    case .list(let list) where list.lead == .time: view.blocks = view.blocks.map(\.withoutPicks)
    default: break
    }
    let block = view.block(block.id) ?? block
    let limit = Self.rowsInCard(block)
    let groups = { limit in
      Rules.cut(view, block, state: state, limit: limit, now: clock.written, hand: clock.hand)
    }
    // A line that hides one row is about as high as the row.
    return Swift.zip(groups(limit), groups(limit + 1)).map { $0.more?.count == 1 ? $1 : $0 }
  }

  /// Sorted, filtered, shuffled and, in a card, cut.
  func parts(of block: Block, in form: KitForm, _ clock: Clock) -> [KitPart] {
    let order = Rules.standing(holding(block), block, state: ruling)
    let totals = Set(order.filter { $0.row["isTotal"] == .bool(true) }.map(\.index))
    let counted = order.filter { !totals.contains($0.index) }
    let numbers = Dictionary(uniqueKeysWithValues: counted.enumerated().map { ($1.index, $0 + 1) })
    let groups = form == .card ? cut(block, clock) : Self.whole(order)
    return groups.map { group in
      KitPart(
        name: group.group.isEmpty ? nil : group.group,
        rows: group.rows.map { KitPart.Row(index: $0, number: numbers[$0] ?? $0 + 1) },
        count: group.rows.count { !totals.contains($0) } + (group.more?.count ?? 0),
        more: group.line,
        rowsBelowMore: group.rows.reversed().prefix { totals.contains($0) }.count)
    }
  }

  /// What a filter leaves out though nobody can tell whether it fits.
  func unshown(_ block: Block) -> String? {
    Rules.sayUnshown(holding(block), block, state: ruling)
  }

  /// Every row, in its group.
  private static func whole(_ rows: [(index: Int, row: KitRow)]) -> [CutGroup] {
    let named = rows.map { (index: $0.index, name: $0.row["group"]?.text ?? "") }
    var names: [String] = []
    for row in named where !names.contains(row.name) { names.append(row.name) }
    return names.map { name in
      CutGroup(
        group: name, rows: named.filter { $0.name == name }.map(\.index), more: nil, line: nil)
    }
  }
}

extension Block {
  /// The same without what the bot marked, for a cut that goes by time alone.
  fileprivate var withoutPicks: Block {
    switch self {
    case .calendar(var calendar):
      calendar.events = calendar.events?.map { event in
        var event = event
        event.pick = nil
        return event
      }
      return .calendar(calendar)
    case .list(var list):
      for place in list.rows.indices { list.rows[place].pick = nil }
      return .list(list)
    default: return self
    }
  }
}
