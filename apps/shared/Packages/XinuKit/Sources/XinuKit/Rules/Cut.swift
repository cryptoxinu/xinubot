import Foundation
import XinuProtocol

/// What a cut hides: how many, up to two names, and the range of their values where they have one.
public struct More: Equatable, Sendable, Codable {
  public struct Range: Equatable, Sendable, Codable {
    public var count: Int
    public var from: Double
    public var to: Double
    public var unit: String
  }

  public var count: Int
  public var names: [String]
  public var others: Int
  public var valued: Range?
}

public struct CutGroup: Equatable, Sendable, Codable {
  public var group: String
  /// The rows that stand, as places in the block.
  public var rows: [Int]
  public var more: More?
  /// The line that says what is hidden; nil when nothing is.
  public var line: String?
}

private struct Seen {
  var index: Int
  var name = ""
  var time: String?
  var value: Amount?
  var pick = false
  var keep = false
  /// A total of other rows.
  var total = false
  var group = ""
}

/// What a card shows of a view, and what it says of the rest (R-404, R-406).
extension Rules {
  public enum Card {
    public static let more = 3
    public static let rows = 3
    public static let controls = 2
  }

  /// The key of the column that a row is judged by: the one that decides, else the total, else the last with money.
  public static func valueColumn(_ t: TableBlock) -> String? {
    let found =
      t.columns.first { $0.decides == true } ?? t.columns.first {
        t.total?.contains($0.key) == true
      }
      ?? t.columns.last { $0.kind == .money || $0.kind == .sum }
      ?? t.columns.last {
        $0.kind.map { [.number, .score, .percent, .share].contains($0) } ?? false
      }
    return found?.key
  }

  private static func isTotal(_ row: KitRow) -> Bool { row["isTotal"] == .bool(true) }

  private static func isKept(_ row: KitRow) -> Bool {
    row["keep"] == .bool(true) || row["state"] == .string("not_checked")
  }

  private static func seen(
    _ block: Block, _ row: KitRow, _ index: Int, _ judge: (KitRow) -> KitRow
  ) -> Seen {
    var seen = Seen(index: index)
    seen.pick = row["pick"] == .bool(true)
    seen.keep = isKept(row)
    seen.total = isTotal(row)
    seen.group = text(row["group"])
    if case .table(let table) = block {
      let key = valueColumn(table)
      seen.name = text(table.columns.first.flatMap { row[$0.key] })
      seen.value = key.flatMap { Amount(judge(row)[$0]) }
      if seen.value?.unit == "" {
        seen.value?.unit = table.columns.first { $0.key == key }?.unit ?? ""
      }
      return seen
    }
    seen.name = text(row["title"])
    if Moment(row["at"])?.minute != nil { seen.time = clock(text(row["at"])) }
    seen.value = Amount(row["end"])
    if seen.value?.unit == "", case .list(let list) = block { seen.value?.unit = list.unit ?? "" }
    return seen
  }

  private static func more(_ hidden: [Seen], _ hand: Hand) -> More? {
    if hidden.isEmpty { return nil }
    let names = hidden.prefix(2).map { s in
      if let time = s.time { return "\(s.name) at \(hand.time(time))" }
      guard hidden.count == 1, let value = s.value, !value.unit.isEmpty else { return s.name }
      return "\(s.name), \(hand.number(sayAmount(value.n, unit: value.unit)))"
    }
    var more = More(count: hidden.count, names: names, others: hidden.count - names.count)
    let values = hidden.compactMap(\.value)
    if hidden.count > 2, values.count > 1, let unit = values.first?.unit, !unit.isEmpty,
      values.allSatisfy({ $0.unit == unit }), let low = values.map(\.n).min(),
      let high = values.map(\.n).max()
    {
      more.valued = More.Range(count: values.count, from: low, to: high, unit: unit)
    }
    return more
  }

  /// "2 more: Dentist at 15:30, Pick up the print at 18:00", "3 more, from 240 to 301 EUR".
  static func say(_ m: More, _ hand: Hand = .shared) -> String {
    guard let v = m.valued else {
      let rest = m.others == 0 ? "" : " and \(m.others) \(m.others == 1 ? "other" : "others")"
      let between = m.names.contains { $0.contains(",") } ? "; " : ", "
      return "\(m.count) more: \(m.names.joined(separator: between))\(rest)"
    }
    let range =
      v.from == v.to
      ? "at \(hand.number(sayAmount(v.from, unit: v.unit)))"
      : "from \(hand.number(sayNumber(v.from, unit: v.unit))) to \(hand.number(sayAmount(v.to, unit: v.unit)))"
    return v.count == m.count
      ? "\(m.count) more, \(range)" : "\(m.count) more, \(v.count) of them \(range)"
  }

  /// "2 more: Paint, Lamps; also Net, VAT": a total that stands over the last one is no row that is counted, and is named.
  private static func line(_ more: More?, _ totals: [Seen], _ hand: Hand) -> String? {
    if totals.isEmpty { return more.map { say($0, hand) } }
    let rest = totals.count - 2
    let names = totals.prefix(2).map(\.name).joined(separator: ", ")
    let also = names + (rest <= 0 ? "" : " and \(rest) \(rest == 1 ? "other" : "others")")
    return more.map { "\(say($0, hand)); also \(also)" } ?? "Also \(also)"
  }

  /// The rows of a block in the order they stand: sorted, filtered and shuffled as the state says. A total row stands
  /// below what is sorted or shuffled, and goes when a finger has taken out rows that it is a total of.
  public static func standing(_ view: KitView, _ block: Block, state given: KitState = [:]) -> [(
    index: Int, row: KitRow
  )] {
    let state = view.standing(given)
    var (bare, own, by) = (block, Filter?.none, String?.none)
    switch block {
    case .list(var b):
      (own, by) = (b.where, b.sort)
      b.where = nil
      bare = .list(b)
    case .table(var b):
      (own, by) = (b.where, b.sort)
      b.where = nil
      bare = .table(b)
    default: break
    }
    let tapped = filter(state[key(block.id, .where)])
    let wheres = [own, tapped].compactMap(\.self)
    let judge = judged(block)
    let kept = (view.rows(of: bare, state: state) ?? []).enumerated().map { (index: $0, row: $1) }
      .filter { entry in wheres.allSatisfy { matches(judge(entry.row), $0, state) } }
      .filter { tapped == nil || !isTotal($0.row) }
    let below = { (list: [(index: Int, row: KitRow)]) in
      list.filter { !isTotal($0.row) } + kept.filter { isTotal($0.row) }
    }
    if case .array(let order) = state[key(block.id, .order)] {
      let place = { (e: (index: Int, row: KitRow)) in
        let id = text(e.row["id"])
        return order.firstIndex(of: .string(id.isEmpty ? String(e.index) : id)) ?? order.count
      }
      return below(kept.sorted { (place($0), $0.index) < (place($1), $1.index) })
    }
    guard let field = state[key(block.id, .sort)]?.text ?? by else { return kept }
    return below(sorted(kept.map { judge($0.row) }, by: field).map { kept[$0] })
  }

  /// "1 not shown: total not known": the rows that a filter leaves out though nobody can tell whether they fit. What
  /// keeps a row out for sure, another part of a filter among it, is no such thing.
  static func sayUnshown(_ view: KitView, _ block: Block, state given: KitState = [:]) -> String? {
    let state = view.standing(given)
    var (rows, own) = ([KitRow](), Filter?.none)
    switch block {
    case .list(let b): (rows, own) = (b.rows.filter { $0.isTotal != true }.map(\.row), b.where)
    case .table(let b): (rows, own) = (b.rows.filter { $0.isTotal != true }.map(\.row), b.where)
    default: return nil
    }
    let wheres = [own, filter(state[key(block.id, .where)])].compactMap(\.self)
    guard wheres.contains(where: \.hasEnds) else { return nil }
    let judge = judged(block)
    let open = { (row: KitRow, filter: Filter) in isOpen(judge(row), filter, state) }
    rows = rows.filter { row in
      wheres.contains { open(row, $0) }
        && wheres.allSatisfy { open(row, $0) || matches(judge(row), $0, state) }
    }
    if rows.isEmpty { return nil }
    let gaps = wheres.compactMap { filter -> Gap? in
      let own = rows.filter { open($0, filter) }
      return own.isEmpty ? nil : gap(.count, nil, filter, block, own)
    }
    return KitWords.notShown(
      rows.count, one(gaps.map(\.name)), isWord: gaps.contains(where: \.isWord))
  }

  /// The first row that is not over: by its state, else by the clock where rows have a time.
  private static func firstOpen(
    _ rows: [Seen], _ block: Block, _ source: [Int: KitRow], _ now: String?
  ) -> Int {
    switch block {
    case .timeline: break
    case .calendar(let b) where b.kind == .day: break
    default: return 0
    }
    let at = Moment(now)
    let first = rows.firstIndex { seen in
      let row = source[seen.index] ?? [:]
      if let state = row["state"] { return state != .string("done") }
      guard let at, let end = Moment(row["until"]) ?? Moment(row["at"]), end.minute != nil else {
        return true
      }
      return end.instant > at.instant
    }
    return first ?? max(0, rows.count - 1)
  }

  /// At most `limit` rows a group, and the last total row below them. A pick, a row that was not checked and one that
  /// failed are never cut. What happens in order is shown from where it stands now, with the last thing done before it.
  /// `now` is local: "2027-03-11T09:41".
  static func cut(
    _ view: KitView, _ block: Block, state: KitState = [:], limit: Int = Card.rows,
    now: String? = nil, hand: Hand = .shared
  ) -> [CutGroup] {
    var limit = limit
    var before = 0
    if case .calendar(let b) = block, b.kind != .day { limit = .max }
    if case .timeline = block { before = 1 }
    let standing = standing(view, block, state: state)
    let source = Dictionary(uniqueKeysWithValues: standing.map { ($0.index, $0.row) })
    let judge = judged(block)
    let rows = standing.map { seen(block, $0.row, $0.index, judge) }
    var groups: [String] = []
    for row in rows where !groups.contains(row.group) { groups.append(row.group) }
    return groups.map { group in
      let own = rows.filter { $0.group == group }
      // A total is none of the rows that are counted.
      let mine = own.filter { !$0.total }
      let total = own.last { $0.total }
      let open = firstOpen(mine, block, source, now)
      // The last three of a day that is over, never an empty card.
      let from = min(max(0, open - before), max(0, mine.count - limit))
      let held = mine.filter { $0.keep || $0.pick }
      let free = mine[from...].filter { !$0.keep && !$0.pick }.prefix(max(0, limit - held.count))
      let totals = own.filter { $0.index == total?.index || ($0.total && $0.keep) }
      let stand = Set((held + free + totals).map(\.index))
      let hidden = (mine[from...] + mine[..<from]).filter { !stand.contains($0.index) }
      let more = more(hidden, hand)
      return CutGroup(
        group: group, rows: own.map(\.index).filter(stand.contains), more: more,
        line: line(more, own.filter { $0.total && !stand.contains($0.index) }, hand))
    }
  }

  static func isControl(_ block: Block) -> Bool {
    switch block {
    case .choice, .slider, .stepper, .picker, .field, .button, .timer: true
    default: false
    }
  }

  /// The blocks of the card: the lead and at most three more in the order of `blocks`, two of them controls. A warning,
  /// a part that was left out and what was not checked are among them, and stand even where they are more than three.
  public static func cardBlocks(_ view: KitView, state given: KitState = [:]) -> [BlockId] {
    let state = view.standing(given)
    var (inside, formed): (Set<BlockId>, Set<BlockId>) = ([], [])
    for block in view.blocks {
      switch block {
      case .columns(let b): inside.formUnion(b.blocks)
      case .strip(let b): inside.formUnion(b.blocks)
      case .section(let b): formed.formUnion(b.blocks)
      case .chart(let b): if let range = b.range { formed.insert(range) }
      default: break
      }
    }
    let never = { (block: Block) -> Bool in
      switch block {
      case .text(let b): b.kind == .warning
      case .leftOut: true
      case .list, .timeline:
        (view.rows(of: block, state: state) ?? []).contains(where: isKept)
      default: false
      }
    }
    let all = view.blocks.filter { $0.when.map { matches(state, $0, state) } ?? true }
    let lead = all.first { $0.id == view.lead } ?? all.first
    var room = Card.more - all.count { $0.id != lead?.id && never($0) }
    var controls = Card.controls
    let kept = all.filter { block in
      if block.id == lead?.id || never(block) { return true }
      if inside.contains(block.id) { return false }
      switch block {
      case .section, .tabs: return false
      default: break
      }
      if isControl(block) {
        if formed.contains(block.id) { return false }
        controls -= 1
        if controls < 0 { return false }
      }
      room -= 1
      return room >= 0
    }
    return [lead?.id].compactMap(\.self) + kept.map(\.id).filter { $0 != lead?.id }
  }
}
