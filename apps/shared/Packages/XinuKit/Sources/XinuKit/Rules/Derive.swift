import Foundation
import XinuProtocol

/// A value that cannot be worked out, with its place in the view.
public struct DeriveFault: Equatable, Sendable {
  public enum Code: String, Sendable {
    case noSuchRows = "no_such_rows"
    case noSuchField = "no_such_field"
    case noSuchValue = "no_such_value"
    case noNumbers = "no_numbers"
    case unclearNumber = "unclear_number"
    case tooLarge = "too_large"
    case mixedUnits = "mixed_units"
    case mixedZones = "mixed_zones"
    case noDates = "no_dates"
    case goingRound = "going_round"
  }

  public var path: String
  public var code: Code
}

/// What a rule gives. No result means that the rows do not say.
struct Outcome {
  var result: Scalar?
  var total: Double?
  var missing = 0
  var unit = ""
}

struct Failed: Error {
  var code: DeriveFault.Code
}

private struct Given {
  var row: KitRow
  var v: JSONValue?
}

private struct Amounts {
  var list: [Double]
  var unit: String
  var missing: Int
  var sum: Double { Rules.tidy(list.reduce(0, +)) }
}

extension Rules {
  /// Works out every value of a view that names a rule. `state` moves the controls; without it they stand as sent.
  /// `today` is the owner's date, "2027-03-11": days until another are counted anew with it, and without it they stand
  /// as they were.
  public static func derive(_ view: KitView, state: KitState = [:], today: String? = nil) -> (
    view: KitView, faults: [DeriveFault]
  ) {
    let held = view.standing(state)
    let values = Held(state: held, today: today)
    var now = arranged(view, state)
    // A value may stand on another that is worked out: a share of a sum, the best score of a table.
    for _ in 0..<5 {
      let before = now
      var faults: [DeriveFault] = []
      now.blocks = now.blocks.map { block in
        if case .table(let table) = block { .table(fill(table, now.blocks, held)) } else { block }
      }
      let tables = now
      now.blocks = now.blocks.map { fillFromRows(tables, $0, held) }
      let worked = now
      now.blocks = now.blocks.enumerated().map { i, block in
        fill(worked, block, "blocks[\(i)]", values, &faults)
      }
      now.aside = fill(worked, now.aside, "aside", values, &faults)
      if now == before { return (now, faults) }
    }
    return (now, [DeriveFault(path: "blocks", code: .goingRound)])
  }

  /// Where each row stands in time: by the fields that say when, else by its labels, where all that have an order
  /// agree.
  private static func places(_ rows: [KitRow]) -> [Int]? {
    let own = rows.compactMap { row in
      ["at", "day", "date", "x"].lazy.compactMap { Moment.day(row[$0]) }.first
    }
    if own.count == rows.count { return own.map(\.instant) }
    let labels = { (key: String) -> [Int]? in
      let year = ["year", "jahr", "season", "saison"].contains { key.lowercased().hasPrefix($0) }
      let texts = rows.map { row in
        if case .string(let label) = row[key] { label } else { year ? text(row[key]) : "" }
      }
      return texts.contains("") ? nil : Order.places(texts)
    }
    // A plan or an axis.
    for key in ["at", "x"] where rows.allSatisfy({ $0[key] != nil }) { return labels(key) }
    let found = (rows.first ?? [:]).keys.compactMap { $0 == "id" ? nil : labels($0) }
    guard let one = found.first else { return nil }
    return found.allSatisfy { $0 == one } ? one : nil
  }

  /// Oldest first, or nil where code cannot tell which of them came first.
  static func inTime(_ rows: [KitRow]) -> [KitRow]? {
    places(rows).map { places in
      zip(rows, places).enumerated()
        .sorted { ($0.element.1, $0.offset) < ($1.element.1, $1.offset) }.map(\.element.0)
    }
  }

  /// What a block says of the unit of a field, for a cell that is a bare number.
  static func unit(of field: String?, in block: Block?) -> String {
    switch block {
    case .table(let b):
      let column = b.columns.first { $0.key == field }
      return column?.unit ?? (column?.kind == .percent || column?.kind == .share ? "%" : "")
    case .list(let b): return field == "end" ? b.unit ?? "" : ""
    case .chart(let b): return b.series.first { $0.name == field }?.unit ?? b.unit ?? ""
    default: return ""
    }
  }

  /// The unit that a figure is told in: the one that was given, if there is one. But the host has taken it from the rows
  /// that stood there then, and a finger may have chosen others since: a currency that is not theirs is not kept. An
  /// amount that names its own, "25 USD", has none beside it.
  static func told(in given: String?, _ result: Scalar?, _ unit: String) -> String? {
    var own = ""
    if case .text(let text) = result { own = Amount(.string(text))?.unit ?? "" }
    let isNamed = !Amount.money(in: own).isEmpty && !Amount.money(in: given ?? "").isEmpty
    if let given, !isNamed, !Amount.isOtherMoney(given, unit) { return given }
    return unit.isEmpty ? nil : unit
  }

  private static func amounts(_ given: [Given], _ unit: String) throws(Failed) -> Amounts {
    var found: [Amount] = []
    var (unclear, tooLarge, unread) = (false, false, false)
    for g in given {
      switch Amount.read(g.v) {
      case .number(let amount): found.append(amount)
      case .unclear: unclear = true
      case .tooLarge: tooLarge = true
      case .unread: unread = true
      case .none: break
      }
    }
    if unclear { throw Failed(code: .unclearNumber) }
    if tooLarge { throw Failed(code: .tooLarge) }
    if found.isEmpty, given.contains(where: { !isEmpty($0.v) }) { throw Failed(code: .noNumbers) }
    // A short sum would stand beside a row that shows its amount.
    if !found.isEmpty, unread { throw Failed(code: .unclearNumber) }
    let units = found.map { $0.unit.isEmpty ? unit : $0.unit }.filter { !$0.isEmpty }
    if Set(units.map(Amount.canonical)).count > 1 { throw Failed(code: .mixedUnits) }
    return Amounts(
      list: found.map(\.n), unit: units.first ?? "", missing: given.count - found.count)
  }

  /// One rule over rows, of the block that they stand in. A row that a filter cannot judge is not in the number, and is
  /// counted as one that the number lacks.
  static func workOut(_ w: Worked, _ rows: [KitRow], _ state: KitState, _ block: Block?)
    throws(Failed) -> Outcome
  {
    if w.rule == nil { return Outcome() }
    let lacks = Lacks(block)
    var got = try reckon(w, rows, state, block, lacks)
    guard let filter = w.where, filter.hasEnds else { return got }
    let field = w.of?.field ?? "end"
    got.missing += rows.count { row in
      guard isOpen(lacks.judge(row), filter, state) else { return false }
      // The whole of a share has every row in it, and has counted those that lack its own field.
      if w.rule != .share { return true }
      var own = lacks.of(row)
      return Amount(row[field]) != nil && !own.isPart(field)
    }
    return got
  }

  private static func reckon(
    _ w: Worked, _ rows: [KitRow], _ state: KitState, _ block: Block?, _ lacks: Lacks
  ) throws(Failed) -> Outcome {
    guard let rule = w.rule else { return Outcome() }
    let stand =
      w.where.map { filter in
        rows.filter { matches(lacks.judge($0), filter, state) }
      } ?? rows
    let kept = stand.map(lacks.judge)
    let field = w.of?.field
    if let field, !rows.isEmpty, !rows.contains(where: { $0[field] != nil }) {
      throw Failed(code: .noSuchField)
    }
    switch rule {
    case .count:
      let n = field.map { field in kept.count { !isEmpty($0[field]) } } ?? kept.count
      return Outcome(result: .number(Double(n)))
    case .progress: return progress(kept, field, w)
    case .booked, .freeFrom, .nights, .days: return try time(rule, kept)
    default: break
    }
    guard let field else {
      // What stands at the end of its rows is what a list adds up.
      guard rows.contains(where: { $0["end"] != nil }) else { throw Failed(code: .noSuchField) }
      var asked = w
      asked.of?.field = "end"
      return try reckon(asked, rows, state, block, lacks)
    }
    let given = { (rows: [KitRow]) in rows.map { Given(row: $0, v: $0[field]) } }
    let own = unit(of: field, in: block)
    let ordered = { (rows: [KitRow]) -> [KitRow]? in inTime(rows) ?? (rows.count < 2 ? rows : nil) }
    if [.min, .max, .last].contains(rule) {
      return try choose(rule, given(kept), w.show, own, ordered)
    }
    guard let inOrder = rule == .change ? ordered(kept) : kept else { throw Failed(code: .noDates) }
    // A sum counts what is known of a row, and the row as one that is not known whole.
    let isAdded = rule == .sum || rule == .share
    let parts = { (rows: [KitRow]) -> Int in
      rows.count { row in
        var own = lacks.of(row)
        return own.isPart(field)
      }
    }
    var got = try amounts(given(isAdded ? stand : inOrder), own)
    if isAdded { got.missing += parts(stand) }
    switch rule {
    case .sum:
      if got.list.isEmpty, got.missing > 0 { return Outcome(missing: got.missing) }
      return Outcome(result: .number(got.sum), missing: got.missing, unit: got.unit)
    case .mean:
      if got.list.isEmpty { return Outcome(missing: got.missing) }
      return Outcome(
        result: .number(tidy(got.sum / Double(got.list.count))), missing: got.missing,
        unit: got.unit)
    case .share:
      var all = try amounts(given(rows), own)
      all.missing += parts(rows)
      if all.sum == 0 { return Outcome(missing: all.missing) }
      return Outcome(
        result: .number(tidy(got.sum / all.sum * 100)), missing: all.missing, unit: "%")
    case .change:
      guard got.list.count > 1, let first = got.list.first, let last = got.list.last else {
        return Outcome(missing: got.missing)
      }
      if w.as != .percent {
        return Outcome(result: .number(tidy(last - first)), missing: got.missing, unit: got.unit)
      }
      if first == 0 { return Outcome(missing: got.missing) }
      return Outcome(
        result: .number(tidy((last - first) / abs(first) * 100)), missing: got.missing, unit: "%")
    default: return Outcome()
    }
  }

  private static func progress(_ rows: [KitRow], _ field: String?, _ w: Worked) -> Outcome {
    let done = rows.count { row in
      field.map { row[$0] == .bool(true) }
        ?? (row["done"] == .bool(true) || row["state"] == .string("done"))
    }
    if w.as != .percent { return Outcome(result: .number(Double(done)), total: Double(rows.count)) }
    if rows.isEmpty { return Outcome() }
    return Outcome(result: .number(tidy(Double(done) / Double(rows.count) * 100)), unit: "%")
  }

  private static func choose(
    _ rule: Rule, _ given: [Given], _ show: String?, _ unit: String,
    _ ordered: ([KitRow]) -> [KitRow]?
  ) throws(Failed) -> Outcome {
    let there = given.filter { !isEmpty($0.v) }
    let missing = given.count - there.count
    let say = { (g: Given) throws(Failed) -> Outcome in
      guard let v = (show.map { g.row[$0] } ?? g.v)?.asScalar else {
        throw Failed(code: .noSuchField)
      }
      if show == nil, case .number = v { return Outcome(result: v, missing: missing, unit: unit) }
      return Outcome(result: v, missing: missing)
    }
    if rule == .last {
      guard let rows = ordered(there.map(\.row)) else { throw Failed(code: .noDates) }
      guard let last = rows.last, let g = there.first(where: { $0.row == last })
      else {
        return Outcome(missing: missing)
      }
      return try say(g)
    }
    do { _ = try amounts(there, unit) } catch  where error.code != .noNumbers { throw error } catch
    {}
    var best: Given?
    for g in there {
      guard let held = best else {
        best = g
        continue
      }
      guard let order = compare(g.v, held.v) else { throw Failed(code: .noNumbers) }
      if rule == .max ? order > 0 : order < 0 { best = g }
    }
    return try best.map(say) ?? Outcome(missing: missing)
  }

  private static func time(_ rule: Rule, _ rows: [KitRow]) throws(Failed) -> Outcome {
    let moments = rows.map { row in
      (
        row: row, start: ["at", "from", "day", "date"].lazy.compactMap { Moment(row[$0]) }.first,
        end: ["until", "to"].lazy.compactMap { Moment(row[$0]) }.first
      )
    }
    let seen = moments.flatMap { [$0.start, $0.end].compactMap(\.self) }.filter { $0.minute != nil }
    if seen.contains(where: { $0.offset == nil }), seen.contains(where: { $0.offset != nil }) {
      throw Failed(code: .mixedZones)
    }
    var missing = 0
    if rule == .nights || rule == .days {
      var stays: [(from: Int, to: Int)] = []
      for m in moments {
        guard let first = m.start?.day else {
          missing += 1
          continue
        }
        stays.append((first, (m.end?.day ?? first) + (rule == .days ? 1 : 0)))
      }
      return Outcome(result: .number(Double(covered(stays))), missing: missing)
    }
    var spans: [(from: Int, to: Int, text: String)] = []
    for m in moments {
      guard let start = m.start, start.minute != nil else {
        missing += 1
        continue
      }
      if rule == .booked, m.end == nil { missing += 1 }
      var to = start.instant
      if var end = m.end {
        let dated = end.day != nil
        end.day = end.day ?? start.day
        // An event that ends "before" it starts and names no day ends after midnight.
        to = end.instant < start.instant && !dated ? end.instant + 1440 : end.instant
      }
      let last = m.end == nil ? m.row["at"] : (m.row["until"] ?? m.row["to"])
      spans.append((start.instant, max(start.instant, to), text(last)))
    }
    if rule == .freeFrom {
      var latest: (from: Int, to: Int, text: String)?
      for s in spans where s.to > latest?.to ?? .min { latest = s }
      return Outcome(result: latest.map { .text($0.text) }, missing: missing)
    }
    let booked = covered(spans.map { ($0.from, $0.to) })
    return Outcome(result: .number(Double(booked)), missing: missing, unit: "min")
  }

  /// How much the spans cover, where they overlap only once. The work is that of the spans, however long each of them is.
  private static func covered(_ spans: [(from: Int, to: Int)]) -> Int {
    var (all, until) = (0, Int.min)
    for span in spans.sorted(by: { $0.from < $1.from }) {
      all += max(0, span.to - max(span.from, until))
      until = max(until, span.to)
    }
    return all
  }

  /// The columns that code fills: a share of a column, a sum of columns, a score by weights. A sum is of what is known,
  /// and says what it lacks (`sayLack`). A share and a score need all that they stand on.
  private static func computed(
    _ c: Column, _ table: TableBlock, _ blocks: [Block], _ state: KitState
  ) -> [Double?]? {
    let read = { (row: JSONObject, key: String) in Amount(row[key])?.n }
    if c.kind == .sum, c.of != nil {
      let keys = c.partsOnce
      return table.rows.map(\.cells).map { row in
        if keys.contains(where: { Amount.isUnread(row[$0]) }) { return nil }
        let known = keys.compactMap { read(row, $0) }
        return known.isEmpty ? nil : tidy(known.reduce(0, +))
      }
    }
    // Only what ranks or weighs needs the rows as they are judged.
    guard c.kind == .share || c.kind == .score else { return nil }
    let whole = table.rows.map(\.cells).map(judged(.table(table)))
    let counted = zip(table.rows, whole).filter { $0.0.isTotal != true }.map(\.1)
    if c.kind == .share, let key = c.of?.first {
      let known = counted.compactMap { read($0, key) }
      let all = known.count < counted.count ? 0 : tidy(known.reduce(0, +))
      return whole.map { row in read(row, key).flatMap { all == 0 ? nil : tidy($0 / all * 100) } }
    }
    guard c.kind == .score, let asked = c.parts else { return nil }
    let parts = asked.map { p in
      let list = whole.map { read($0, p.field) }
      let known = counted.compactMap { read($0, p.field) }
      let (low, high) = (known.min() ?? 0, known.max() ?? 0)
      var weight = p.weight ?? 1
      if let control = p.control, let held = Amount(state[control])?.n {
        let block = blocks.first { $0.id == control }
        if case .slider(let s) = block, s.max > s.min {
          weight = (held - s.min) / (s.max - s.min)
        } else {
          weight = held
        }
      }
      let worth = list.map { n in
        n.map {
          low == high ? 1 : p.good == .low ? (high - $0) / (high - low) : ($0 - low) / (high - low)
        }
      }
      return (weight: max(0, weight), worth: worth)
    }
    let sum = parts.reduce(0) { $0 + $1.weight }
    return whole.indices.map { i in
      if parts.contains(where: { $0.worth[i] == nil }) { return nil }
      let score = parts.reduce(0) { all, p in
        all + (p.worth[i] ?? 0) * (sum == 0 ? 1 / Double(parts.count) : p.weight / sum)
      }
      return half(tidy(score * 100))
    }
  }

  private static func fill(_ table: TableBlock, _ blocks: [Block], _ state: KitState) -> TableBlock
  {
    var table = table
    for column in table.columns {
      guard let values = computed(column, table, blocks, state) else { continue }
      // A part of the whole and a mark are said of a row, and not of a total of rows.
      for i in table.rows.indices where column.kind == .sum || table.rows[i].isTotal != true {
        table.rows[i].cells[column.key] = values[i].flatMap {
          Amount.holds($0) ? JSONValue($0) : nil
        }
      }
    }
    return table
  }

  /// The dots and the tints of a calendar, and the points of a chart that is drawn from rows.
  private static func fillFromRows(_ view: KitView, _ block: Block, _ state: KitState) -> Block {
    let own: BlockId? =
      switch block {
      case .calendar(let b): b.rows
      case .chart(let b): b.rows
      default: nil
      }
    // What was drawn before its rows were left out still stands.
    if case .leftOut = view.block(own) { return block }
    if case .calendar(var b) = block {
      let dated = (view.counted(block, state: state) ?? []).compactMap { row in
        row.day.map { (row: row, day: $0) }
      }
      let marks = Set(dated.map(\.day)).sorted().map(Moment.text)
      guard b.rows != nil, let field = b.field else {
        // The last row has gone to another month, and its dot with it. One without rows has the dots of the bot.
        if !marks.isEmpty || b.rows != nil || b.events?.isEmpty == false {
          b.marks = marks.isEmpty ? nil : marks
        }
        return .calendar(b)
      }
      var byDay: [Int: Double] = [:]
      for d in dated {
        if let n = Amount(d.row[field])?.n { byDay[d.day] = max(n, byDay[d.day] ?? n) }
      }
      b.marks = marks
      b.values = byDay.sorted { $0.key < $1.key }.map {
        DayValue(day: Moment.text($0.key), value: $0.value)
      }
      return .calendar(b)
    }
    guard case .chart(var b) = block, b.rows != nil, let by = b.by else { return block }
    let from = view.block(b.rows).flatMap { view.counted($0, state: state) } ?? []
    let rows = (inTime(from) ?? from).filter { !isEmpty($0[by]) }.map(judged(view.block(b.rows)))
    b.x = rows.map { text($0[by]) }
    for i in b.series.indices {
      guard let field = b.series[i].field else { continue }
      b.series[i].values = rows.map { row in Amount(row[field]).map { .value($0.n) } ?? .null }
    }
    return .chart(b)
  }

  private static func fill(
    _ view: KitView, _ value: Value?, _ path: String, _ held: Held,
    _ faults: inout [DeriveFault]
  ) -> Value? {
    let state = held.state
    if case .worked(let w) = value, w.isOfTwo {
      let out = w.standsOn.contains { if case .leftOut = view.block($0) { true } else { false } }
      return out ? value : .worked(fillOfTwo(view, w, path, held, &faults))
    }
    guard case .worked(var w) = value, w.rule != nil, let of = w.of, of.source == nil else {
      return value
    }
    let block = view.block(of.block)
    // What was worked out before its rows were left out still stands.
    if case .leftOut = block { return value }
    let asked = w.unit
    (w.result, w.total, w.missing) = (nil, nil, nil)
    guard let rows = block.flatMap({ view.ruled($0, by: w, state: state) }) else {
      faults.append(DeriveFault(path: "\(path).of", code: .noSuchRows))
      return .worked(w)
    }
    do throws(Failed) {
      let got = try workOut(w, rows, state, block)
      if Amount.isTooLarge(got.result.map { JSONValue($0) }) { throw Failed(code: .tooLarge) }
      (w.result, w.total, w.missing) = (got.result, got.total, got.missing == 0 ? nil : got.missing)
      w.unit = told(in: asked, got.result, got.unit)
    } catch {
      faults.append(DeriveFault(path: "\(path).of", code: error.code))
    }
    return .worked(w)
  }

  private static func fill(
    _ view: KitView, _ block: Block, _ path: String, _ held: Held,
    _ faults: inout [DeriveFault]
  ) -> Block {
    switch block {
    case .stat(var b):
      b.value = fill(view, b.value, "\(path).value", held, &faults) ?? b.value
      b.note = fill(view, b.note, "\(path).note", held, &faults)
      b.change = fill(view, b.change, "\(path).change", held, &faults)
      b.goal = fill(view, b.goal, "\(path).goal", held, &faults)
      return .stat(b)
    case .list(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      for i in b.rows.indices {
        b.rows[i].end = fill(view, b.rows[i].end, "\(path).rows[\(i)].end", held, &faults)
        b.rows[i].endNote = fill(
          view, b.rows[i].endNote, "\(path).rows[\(i)].endNote", held, &faults)
      }
      return .list(b)
    case .chart(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .chart(b)
    case .table(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      // A finger's filter hides the rows that the foot counts, as it hides the totals that a bot wrote.
      let isWhole = held.state[key(b.id, .where)] == nil
      let foot = (isWhole ? b.total ?? [] : []).enumerated().compactMap { i, field -> Worked? in
        let sum = Value.worked(Worked(rule: .sum, of: RowsRef(block: b.id, field: field)))
        let filled = fill(view, sum, "\(path).foot[\(i)]", held, &faults)
        return if case .worked(let w) = filled { w } else { nil }
      }
      b.foot = foot.isEmpty ? nil : foot
      return .table(b)
    case .timeline(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .timeline(b)
    case .calendar(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .calendar(b)
    case .board(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .board(b)
    case .media(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .media(b)
    case .map(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .map(b)
    case .tree(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .tree(b)
    case .drawing(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .drawing(b)
    case .section(var b):
      b.aside = fill(view, b.aside, "\(path).aside", held, &faults)
      return .section(b)
    default: return block
    }
  }

  /// A value in words, as the lines of code say it.
  static func say(_ value: Value?, unit: String = "", _ hand: Hand = .shared) -> String {
    switch value {
    case nil, .unknown: return ""
    case .text(let text): return text
    case .number(let n): return hand.number(sayAmount(n, unit: unit))
    case .worked(let w):
      guard let result = w.result else { return "–" }
      let own = w.unit ?? unit
      let after = own.isEmpty ? "" : " \(own)"
      // The day of it is the day of the rows; what is said is the time.
      if w.rule == .freeFrom { return hand.time(clock(text(JSONValue(result)))) }
      guard case .number(let n) = result else { return text(JSONValue(result)) + after }
      if w.rule == .until { return hand.number(sayUntil(n, own)) }
      if w.rule == .booked, own == "min" || own.isEmpty { return saySpan(n) }
      if w.rule == .progress, let total = w.total {
        return "\(hand.number(sayNumber(n))) of \(hand.number(sayNumber(total)))\(after)"
      }
      if w.rule == .share || own == "%" {
        return hand.number("\(sayNumber(half(n * 10) / 10))%") + (own == "%" ? "" : after)
      }
      return hand.number(sayAmount(n, unit: own))
    }
  }

  /// "12 days", "today", "3 days ago". Words of the bot, such as "days to go", stand only while there are some.
  private static func sayUntil(_ days: Double, _ unit: String) -> String {
    if days == 0 { return "today" }
    let n = abs(days)
    let plain = "\(sayNumber(n)) \(n == 1 ? "day" : "days")"
    if days < 0 { return "\(plain) ago" }
    return unit.isEmpty || n == 1 ? plain : "\(sayNumber(n)) \(unit)"
  }

  /// "1 cost not known": how many rows a number does not hold, and what these do not say where its column has a name.
  /// Where a word stands in the cell, "included", something is known of it: "1 cost not counted". Empty where the number
  /// holds them all.
  public static func sayMissing(_ value: Value?, in view: KitView) -> String {
    guard case .worked(let w) = value, let missing = w.missing, missing > 0 else { return "" }
    return gap(in: w, view).said(missing)
  }

  /// What rows lack: the name of the one column it is, else none, and whether a word stands there in place of a number.
  struct Gap {
    var name: String?
    var isWord = false

    func said(_ count: Int) -> String {
      isWord ? KitWords.notCounted(count, name) : KitWords.notKnown(count, name)
    }
  }

  static func gap(in worked: Worked, _ view: KitView?) -> Gap {
    guard let view else { return Gap() }
    if let rows = worked.of {
      return gap(worked.rule, rows, worked.where, view)
    }
    let sides = [worked.a, worked.b].flatMap { gaps(by: $0, view) }
    return Gap(name: one(sides.map(\.name)), isWord: sides.contains(where: \.isWord))
  }

  /// What one side of a rule over two values may lack, or nothing at all.
  private static func gaps(by side: Operand?, _ view: KitView) -> [Gap] {
    switch side {
    case .part(let part):
      return [gap(part.rule, part.of, part.where, view)]
    case .text(let name):
      switch view.block(name) {
      case .slider, .stepper: return []
      case .stat(let stat):
        guard case .worked(let worked) = stat.value, worked.missing != nil else { return [] }
        guard let rows = worked.of else { return [Gap()] }
        return [gap(worked.rule, rows, worked.where, view)]
      case nil:
        if let cell = cell(view, name) {
          var lacks = Lacks(cell.block).of(cell.row)
          let isWord = lacks.lacked(cell.field).contains { !isEmpty(cell.row[$0]) }
          return [Gap(isWord: isWord)]
        }
        let isValue = Amount(.string(name)) != nil || Moment.day(.string(name)) != nil
        return isValue ? [] : [Gap()]
      default: return [Gap()]
      }
    default: return []
    }
  }

  private static func gap(
    _ rule: Rule?, _ of: RowsRef, _ filter: Filter?, _ view: KitView
  ) -> Gap {
    let block = view.block(of.block)
    let rows = block.flatMap { view.counted($0.unfiltered, state: view.firstState) } ?? []
    return gap(rule, of.field, filter, block, rows)
  }

  /// What the rows of a block lack for a rule over them: in its own field, and in the one that its filter judges by.
  static func gap(
    _ rule: Rule?, _ field: String?, _ filter: Filter?, _ block: Block?, _ rows: [KitRow]
  ) -> Gap {
    // For the other rules a word or a date is a value like any.
    let needsNumber = rule.map { [Rule.sum, .mean, .share, .change].contains($0) } ?? false
    let own: String? = rule == .count ? nil : field ?? (needsNumber ? "end" : nil)
    let judgedBy = filter.flatMap { $0.hasEnds ? $0.field : nil }
    let asked = [own, judgedBy == own ? nil : judgedBy].compactMap(\.self)
    let lacks = Lacks(block)
    var (open, named, isWord) = ([String](), [String](), false)
    for field in asked {
      let isNumber = needsNumber || field == judgedBy
      var isOpen = false
      for row in rows {
        let value = row[field]
        if !lacks.isSum(field), !isEmpty(value), !isNumber || Moment(value) != nil { continue }
        var lacking = lacks.of(row)
        for key in lacking.lacked(field) {
          isOpen = true
          if !named.contains(key) { named.append(key) }
          if !isEmpty(row[key]) { isWord = true }
        }
      }
      if isOpen { open.append(field) }
    }
    let keys = isWord ? named : open.isEmpty ? asked : open
    guard case .table(let table) = block else { return Gap(isWord: isWord) }
    let names = keys.map { key in
      table.columns.first { $0.key == key }.flatMap { thing($0.title) }
    }
    return Gap(name: one(names), isWord: isWord)
  }

  /// The one name that all of them are, or none.
  static func one(_ names: [String?]) -> String? {
    names.allSatisfy { $0 == names[0] } ? (names.first ?? nil) : nil
  }

  /// The title of a column as a word in a sentence. A sign such as "VAT" stays as it is.
  static func thing(_ title: String) -> String? {
    let words = title.prefix { $0 != "," && $0 != "(" }.split(separator: " ")
      .map { $0.count > 1 && $0 == $0.uppercased() ? String($0) : $0.lowercased() }
    return words.nonEmpty?.joined(separator: " ")
  }
}
