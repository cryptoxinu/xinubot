import Foundation
import Look
import XinuProtocol

/// A table as words: which column names a row, which decides, and what stands in the small print. The phone, the
/// card and the Mac draw the same words in two ways.
struct TableWords {
  let block: TableBlock
  let clock: Clock
  /// The column that the rows stand in the order of, where it holds numbers.
  let ranked: Column?
  let groups: [Group]
  /// What was not checked or failed, below the others.
  let notes: [TableRow]
  /// The foot of each column that the bot wants added up, as the rules worked it out over the rows that stand.
  private let foot: [String: Worked]
  /// The order that the rows stand in now.
  private let sort: String?
  /// The moment that the head of the view says for all of it.
  private let readAt: Millis?
  /// The column that the row is judged by: a score, a sum, or the last one with numbers.
  let total: Column?
  private let best: Double?
  /// The columns of money that do not say which, beside others that do.
  private let unsaid: Set<String>

  struct Group {
    let name: String?
    let rows: [(row: TableRow, number: Int)]
    let count: Int
    let more: String?
    let rowsBelowMore: Int
  }

  /// `sort` is the order that stands now: "-fit".
  init(
    _ block: TableBlock, _ clock: Clock, _ parts: [KitPart] = [], sort: String? = nil,
    readAt: Millis? = nil
  ) {
    self.block = block
    self.readAt = readAt
    self.sort = sort
    foot = Dictionary(
      (block.foot ?? []).compactMap { sum in sum.of?.field.map { ($0, sum) } }
    ) { first, _ in first }
    self.clock = clock
    total = Self.total(of: block)
    best = Self.best(of: block, total)
    unsaid = Self.unsaid(in: block)
    let key = (sort ?? block.sort).map { $0.hasPrefix("-") ? String($0.dropFirst()) : $0 }
    ranked = block.columns.dropFirst().first { $0.key == key && Self.isNumber($0) }
    let facts = block.columns.dropFirst().filter { $0.kind != nil && $0.kind != .text }
    let isNote = { (row: TableRow) in
      row.isTotal != true && (row.keep == true || row.state == .notChecked || row.state == .problem)
        && facts.allSatisfy { row.cells[$0.key]?.double == nil }
    }
    notes = parts.flatMap(\.rows).map { block.rows[$0.index] }.filter(isNote)
    groups = parts.compactMap { part in
      let rows = part.rows.map { (row: block.rows[$0.index], number: $0.number) }
        .filter { !isNote($0.row) }
      guard !rows.isEmpty else { return nil }
      return Group(
        name: part.name, rows: rows,
        count: part.count - part.rows.count { isNote(block.rows[$0.index]) },
        more: part.more, rowsBelowMore: part.rowsBelowMore)
    }
  }

  var name: Column? { block.columns.first }

  private static func total(of block: TableBlock) -> Column? {
    block.columns.dropFirst().first { $0.kind == .score }
      ?? block.columns.dropFirst().last { $0.kind == .sum }
      ?? block.columns.dropFirst().last { isNumber($0) }
  }

  /// The best of a table with a score is its pick, and it moves when the owner weighs anew.
  func isPick(_ row: TableRow) -> Bool {
    if row.isTotal == true { return false }
    if row.pick == true { return true }
    guard let best, let key = total?.key else { return false }
    return row.cells[key]?.double == best
  }

  /// The highest score, where one row alone has it and the bot named no pick.
  private static func best(of block: TableBlock, _ total: Column?) -> Double? {
    guard let total, total.kind == .score,
      !block.rows.contains(where: { $0.pick == true && $0.isTotal != true })
    else { return nil }
    let scores = block.rows.filter { $0.isTotal != true }.compactMap { $0.cells[total.key]?.double }
    return scores.max().flatMap { best in scores.count { $0 == best } == 1 ? best : nil }
  }

  /// Nobody guesses a currency: it is not that of the column beside it. A cell or a title may still name its own.
  private static func unsaid(in block: TableBlock) -> Set<String> {
    let bare = block.columns.dropFirst().filter { ($0.unit ?? "").isEmpty }
    guard block.columns.contains(where: { isNumber($0) && Said.isMoney($0.unit) }) else {
      return []
    }
    let money = bare.filter { column in
      column.kind == .money
        && !column.title.split(whereSeparator: { $0.isWhitespace || ",()".contains($0) })
          .contains { Amount.isMoney(String($0)) }
        && block.rows.contains { $0.cells[column.key]?.double != nil }
    }.map(\.key)
    let sums = bare.filter { $0.kind == .sum && $0.of?.contains(where: money.contains) == true }
    return Set(money + sums.map(\.key))
  }

  func isUnsaid(_ column: Column) -> Bool { unsaid.contains(column.key) }

  /// Whether a number stands there of which nobody knows the currency.
  private func isUnsaid(_ row: TableRow, _ column: Column) -> Bool {
    unsaid.contains(column.key) && row.cells[column.key]?.double != nil
  }

  /// A score, a second price or a number of years does not say what it is of: "68 fit", "610 EUR a year", "7 years cover".
  private func needsName(_ column: Column) -> Bool {
    if column.kind == .time { return false }
    let unit = column.unit ?? ""
    let isTime = ["min", "h", "day", "days", "week", "weeks", "month", "months", "year", "years"]
      .contains(unit)
    let same = block.columns.first { ($0.unit ?? "") == unit && Self.isNumber($0) }
    let isBare = column.kind == .number && unit.isEmpty
    return Self.isNumber(column)
      && (column.kind == .score || isTime || isBare || same?.key != column.key)
  }

  var hasScore: Bool { total?.kind == .score }

  /// The column that a small place shows and never cuts.
  var deciding: Column? {
    let key = Rules.valueColumn(block)
    return block.columns.first { $0.key == key } ?? total
  }

  /// Facts in words stand with the name of the row and have no column of their own.
  var facts: [Column] { block.columns.dropFirst().filter { $0.kind == nil || $0.kind == .text } }
  /// The same of one row, without what is said already with what its sums lack.
  func facts(of row: TableRow) -> [Column] {
    let said = Rules.lacked(block, row.cells, block.columns.map(\.key))
    return facts.filter { !said.contains($0.key) }
  }
  /// What gets a column of its own on the Mac.
  var numbers: [Column] {
    let rest = block.columns.dropFirst().filter { $0.kind != nil && $0.kind != .text }
    guard let total else { return Array(rest) }
    return rest.filter { $0 != total } + [total]
  }

  static func isNumber(_ column: Column) -> Bool {
    switch column.kind {
    case .number, .money, .duration, .percent, .change, .share, .sum, .score: true
    case .text, .time, .date, .unknown, nil: false
    }
  }

  func title(_ row: TableRow) -> String {
    name.flatMap { cell(row, $0, withUnit: true) } ?? ""
  }

  /// A cell in words, or nil where nothing stands.
  func cell(_ row: TableRow, _ column: Column, withUnit: Bool) -> String? {
    guard let value = row.cells[column.key] else { return nil }
    guard let number = value.double else {
      guard let text = value.said, !text.isEmpty else { return nil }
      let stamp = clock.stamp(text)
      return stamp.date == nil && stamp.minute == nil
        ? Written.ofBot(text, in: clock.locale) : clock.short(stamp)
    }
    return said(number, column, withUnit: withUnit)
  }

  /// A cell as it stands under its head, and as it is said to somebody who does not see the head. Only money leaves its
  /// unit to the head, so all else is written once.
  func both(_ row: TableRow, _ column: Column) -> (seen: String?, said: String?) {
    guard let seen = cell(row, column, withUnit: false) else { return (nil, nil) }
    let whole = Said.isMoney(column.unit) ? cell(row, column, withUnit: true) : seen
    let said = [
      whole, isUnsaid(row, column) ? KitWords.noCurrency : nil, lack(row, [column]),
    ]
    return (seen, said.compactMap(\.self).joined(separator: ", "))
  }

  /// "fees not known", "fees included, not ranked": what a sum inside the row lacks. It stands wherever the sum does, and nothing cuts it.
  func lack(_ row: TableRow, _ columns: [Column]? = nil) -> String? {
    Rules.sayLack(block, row.cells, (columns ?? block.columns).map(\.key), sort: sort)
  }

  private func said(_ number: Double, _ column: Column, unit own: String? = nil, withUnit: Bool)
    -> String
  {
    let unit =
      switch column.kind {
      case .percent, .share, .change: column.unit ?? own ?? "%"
      default: column.unit ?? own
      }
    let isBare = !withUnit && Said.isMoney(unit)
    let said =
      column.kind == .duration && (unit == nil || unit == "min")
      ? Rules.saySpan(number)
      : isBare
        ? clock.number(number, unit: unit, decimals: column.decimals)
        : clock.amount(number, unit: unit, decimals: column.decimals)
    return column.kind == .change && number > 0 ? "+" + said : said
  }

  /// A cell where no head of a column stands over it: with its name, where it does not speak for itself.
  func fact(_ row: TableRow, _ column: Column) -> String? {
    guard let said = cell(row, column, withUnit: true) else { return nil }
    let name = column.title.lowercased(with: clock.locale)
    if column.kind == .time { return "\(name) \(said)" }
    if isUnsaid(row, column) { return "\(said) \(name), \(KitWords.noCurrency)" }
    if needsName(column) { return "\(said) \(name)" }
    return [KitWords.yes, KitWords.no].contains(said)
      ? "\(name): \(said.lowercased(with: clock.locale))" : said
  }

  /// "read Wed", where the row is not as old as the head of the view says for all of it.
  func read(_ row: TableRow) -> String? { clock.readApart(row.readAt, from: readAt) }

  /// The head of a column. The one that decides says the money its numbers are in, and each one does where they differ.
  func head(_ column: Column) -> String {
    if isUnsaid(column) { return "\(column.title), \(KitWords.noCurrency)" }
    let units = Set(numbers.compactMap(\.unit).filter(Said.isMoney).map(Amount.canonical))
    let first = numbers.first { Said.isMoney($0.unit) }
    let says = numbers.last { Said.isMoney($0.unit) && $0 == total } ?? first
    guard column == says || units.count > 1, let unit = column.unit, Said.isMoney(unit),
      !column.title.contains(unit)
    else { return column.title }
    return "\(column.title), \(unit)"
  }

  /// "Total cost: 212 EUR", for somebody who does not see the head of the column.
  func spoken(_ column: Column, _ cell: String?) -> String {
    "\(column.title): \(cell ?? KitWords.nothingKnown)"
  }

  /// A column of numbers and the longest things in it, by their letters. To find them by laying every cell out takes
  /// longer than a large table may take.
  struct Span {
    let column: Column
    /// Whoever lays these out knows how wide the column is.
    let longest: [String]
    fileprivate let digits: CGFloat
  }

  /// Every column that stands under a head of its own.
  func spans() -> [Span] {
    numbers.map { column in
      let cells = Set(block.rows.compactMap { cell($0, column, withUnit: false) })
        .map { (words: $0, digits: Self.digits($0)) }
        .sorted { ($0.digits, $0.words) > ($1.digits, $1.words) }
      return Span(
        column: column, longest: cells.prefix(4).map(\.words),
        digits: max(Self.digits(head(column)), cells.first?.digits ?? 0))
    }
  }

  /// About how wide the table is with its numbers under each other.
  static func width(_ spans: [Span]) -> CGFloat {
    spans.reduce(KitSize.tableName) { $0 + KitSpace.row + $1.digits * KitSize.digit }
  }

  /// How wide a word is, in digits. Capitals are wider, and the letters of many scripts as wide as two.
  private static func digits(_ text: String) -> CGFloat {
    text.reduce(0) { width, letter in
      // The numbers of Chinese and Japanese are letters like the others there.
      let isLatin = letter.unicodeScalars.allSatisfy { $0.value < 0x1100 }
      let isWide = letter.isASCII ? "MW@%".contains(letter) : !(isLatin && letter.isNumber)
      return width + (isWide ? 2 : letter.isUppercase ? 1.3 : 1)
    }
  }

  /// The added-up foot of a column, where the bot asked for one.
  func sum(_ column: Column, withUnit: Bool = false) -> String? {
    guard let sum = foot[column.key] else { return nil }
    guard case .number(let number) = sum.result else { return ListRowWords.nothing }
    return said(number, column, unit: sum.unit, withUnit: withUnit || column.unit == nil)
  }

  /// "1 cost not known": a sum never passes for whole where a row does not say, and each says what it lacks.
  var notKnown: String? {
    block.columns.compactMap { column in
      guard let missing = foot[column.key]?.missing, missing > 0 else { return nil }
      let rows = block.rows.filter { $0.isTotal != true }.map(\.row)
      return Rules.gap(.sum, column.key, nil, .table(block), rows).said(missing)
    }.nonEmpty?.joined(separator: " · ")
  }

  /// The foot as a row, for every place that draws no columns. It ends in the sum of the column that the rows end in.
  /// What the sums lack comes before them, so that a card that has no room for all never shows a part as the whole.
  func foot(isNarrow: Bool) -> ListRowWords? {
    let added = block.columns.filter { foot[$0.key] != nil }
    let ends = ranked ?? (isNarrow ? deciding : total)
    guard let main = added.first(where: { $0 == ends }) ?? added.last else { return nil }
    var words = ListRowWords(title: KitWords.total)
    words.isTotal = true
    words.end = sum(main, withUnit: true)
    let noCurrency = { (column: Column) -> String? in
      let isSaid = !isUnsaid(column) || foot[column.key]?.unit != nil
      return !isSaid && foot[column.key]?.result != nil ? KitWords.noCurrency : nil
    }
    words.endNote =
      [main == ends ? nil : main.title.lowercased(with: clock.locale), noCurrency(main)]
      .compactMap(\.self).nonEmpty?.joined(separator: ", ")
    words.kept = notKnown == nil ? 0 : 1
    words.facts =
      [notKnown].compactMap(\.self)
      + added.filter { $0 != main }.compactMap { column in
        sum(column, withUnit: true).map { sum in
          ["\(sum) \(column.title.lowercased(with: clock.locale))", noCurrency(column)]
            .compactMap(\.self).joined(separator: ", ")
        }
      }
    words.detail = words.facts.nonEmpty?.joined(separator: " · ")
    return words
  }

  func note(_ row: TableRow) -> ListRowWords {
    var words = ListRowWords(title: title(row), lead: .warning)
    words.id = row.id
    words.isWarning = true
    let facts = facts.compactMap { fact(row, $0) }.joined(separator: " · ")
    words.detail = facts.isEmpty ? nil : facts
    words.action = row.action
    return words
  }

  /// A row of the table as a row of a list, for the phone, a card and the largest text.
  func row(_ row: TableRow, number: Int?, isNarrow: Bool) -> ListRowWords {
    var words = ListRowWords(title: title(row), lead: number.map { .number($0) } ?? .none)
    words.isTotal = row.isTotal == true
    words.id = row.id
    words.tag = row.tag ?? (isPick(row) ? KitWords.pick : nil)
    words.action = row.action
    if let state = row.state, !words.isTotal { words.lead = .state(state) }
    var used = Set([name?.key].compactMap(\.self))
    // What the order goes by stands at the right, and what decides is the first thing under the name.
    let last = ranked ?? (isNarrow ? deciding : total)
    if let end = last {
      used.insert(end.key)
      if end.kind == .score {
        words.score = row.cells[end.key]?.double
      } else {
        words.end = cell(row, end, withUnit: true)
        if let two = inTwo(row, end) {
          (words.end, words.endNote) = two
        } else if let of = parts(of: row, end) {
          words.endNote = parts(row, of)
          used.formUnion(of)
        } else if hasScore {
          words.endNote = end.title.lowercased(with: clock.locale)
        }
      }
      if isUnsaid(row, end) {
        words.endNote = [words.endNote, KitWords.noCurrency].compactMap(\.self)
          .joined(separator: " · ")
      }
      // As in the table: what a row does not say is no empty place.
      if words.end == nil, words.score == nil, !words.isTotal { words.end = ListRowWords.nothing }
    }
    let summed = block.columns.filter { $0 == last || !used.contains($0.key) }
    let lack = lack(row, summed)
    // Its word is said with what the sum lacks.
    used.formUnion(Rules.lacked(block, row.cells, summed.map(\.key)))
    let first = isNarrow ? [deciding].compactMap(\.self) : []
    var rest = (first + block.columns.filter { !first.contains($0) }).filter { column in
      !used.contains(column.key) && !(last.map { isSaid(row, column, by: $0) } ?? false)
    }.compactMap { column in
      fact(row, column)
    }
    words.kept = lack == nil ? 0 : 1
    rest = [lack].compactMap(\.self) + rest + [read(row)].compactMap(\.self)
    words.facts = rest.enumerated().map { $0 == 0 ? $1.begun : $1 }
    words.detail = rest.isEmpty ? nil : words.facts.joined(separator: " · ")
    return words
  }

  /// The rows of each group. `once`: a word under every number is said in the heading and by no row, where the heading
  /// has room for it.
  func rows(isNarrow: Bool, once: Bool) -> (rows: [[ListRowWords]], word: String?) {
    let rows = groups.map { group in
      group.rows.map {
        row(
          $0.row, number: hasScore && $0.row.isTotal != true ? $0.number : nil, isNarrow: isNarrow)
      }
    }
    let hasRoom =
      once && block.title != nil && block.aside == nil && block.action == nil
      && groups.allSatisfy { $0.name == nil }
    return hasRoom ? ListRowWords.saidOnce(rows) : (rows, nil)
  }

  /// "42,000 pts + 96" is too long for the end of a row: "42,000 pts", and under it "and 96 EUR".
  private func inTwo(_ row: TableRow, _ total: Column) -> (String, String)? {
    guard let said = row.cells[total.key]?.said else { return nil }
    let parts = said.components(separatedBy: " + ")
    guard parts.count == 2 else { return nil }
    return (
      parts[0], KitWords.and([parts[1], total.unit].compactMap(\.self).joined(separator: " "))
    )
  }

  /// A price without fees is the total, and "42,000 pts + 96" has said both of its parts.
  private func isSaid(_ row: TableRow, _ column: Column, by total: Column) -> Bool {
    guard column.kind == .money, total.kind == .money, column.key != total.key else { return false }
    let own = row.cells[column.key]?.double
    if let sum = row.cells[total.key]?.double {
      // 20 USD beside 20 EUR is another price.
      let isSame = Amount.canonical(column.unit ?? "") == Amount.canonical(total.unit ?? "")
      return own == 0 || (own == sum && isSame)
    }
    guard let said = row.cells[total.key]?.said, let bare = cell(row, column, withUnit: false)
    else { return false }
    return said.components(separatedBy: " + ").contains(bare)
  }

  /// What a total is made of: what the bot named, else the two amounts that add up to it.
  private func parts(of row: TableRow, _ total: Column) -> [String]? {
    if total.kind == .sum, total.of != nil { return total.partsOnce }
    guard total.kind == .money, let sum = row.cells[total.key]?.double else { return nil }
    let others = block.columns.filter {
      $0.kind == .money && $0.unit == total.unit && $0.key != total.key
        && (row.cells[$0.key]?.double ?? 0) > 0
    }
    let known = others.compactMap { row.cells[$0.key]?.double }
    guard others.count == 2, abs(known.reduce(0, +) - sum) < 0.005 else { return nil }
    return others.map(\.key)
  }

  /// "198 + 14 fees", and nothing where all is in one price.
  private func parts(_ row: TableRow, _ of: [String]) -> String? {
    let columns = of.compactMap { key in block.columns.first { $0.key == key } }
    let known = columns.filter { (row.cells[$0.key]?.double ?? 0) != 0 }
    guard known.count > 1 else { return nil }
    return known.enumerated().compactMap { place, column in
      cell(row, column, withUnit: false).map {
        place == 0 ? $0 : "\($0) \(column.title.lowercased(with: clock.locale))"
      }
    }.joined(separator: " + ")
  }
}
