import XinuProtocol

/// What a sum inside a row does not know (R-405). An empty cell is not known, and never 0.
extension Rules {
  /// The columns that a sum inside a row lacks. A sum of sums lacks what these lack.
  static func lacked(
    _ table: TableBlock, _ row: KitRow, _ key: String, above: [String] = []
  ) -> [String] {
    if above.contains(key) { return [] }
    let column = table.columns.first { $0.key == key }
    var lacked: [String] = []
    for part in column?.kind == .sum ? column?.of ?? [] : [] {
      for name in self.lacked(table, row, part, above: above + [key])
      where !lacked.contains(name) { lacked.append(name) }
    }
    return lacked.isEmpty && Amount(row[key]) == nil ? [key] : lacked
  }

  /// Whether a number in a row is the sum of only a part of what it is of.
  static func isPart(_ table: TableBlock, _ row: KitRow, _ key: String) -> Bool {
    table.columns.contains { $0.key == key && $0.kind == .sum && $0.of != nil }
      && !isEmpty(row[key]) && !lacked(table, row, key).isEmpty
  }

  /// A row as it is ranked, filtered and drawn by its numbers: a sum that lacks a part stands there like an empty cell,
  /// or a row would win by what nobody knows of it. Only a sum over the rows still counts it, and says that it is not
  /// whole.
  static func judged(_ block: Block?) -> (KitRow) -> KitRow {
    guard case .table(let table) = block else { return { $0 } }
    let sums = table.columns.filter { $0.kind == .sum }.map(\.key)
    if sums.isEmpty { return { $0 } }
    return { row in
      var judged = row
      for key in sums where isPart(table, row, key) { judged[key] = .null }
      return judged
    }
  }

  /// "fees not known": what the sums of these columns lack in a row; nil where each of them is whole.
  static func sayLack(_ table: TableBlock, _ row: KitRow, _ keys: [String]) -> String? {
    var all: [String] = []
    for key in keys where isPart(table, row, key) {
      all += lacked(table, row, key).filter { !all.contains($0) }
    }
    if all.isEmpty { return nil }
    let names = all.compactMap { key in
      table.columns.first { $0.key == key }.flatMap { thing($0.title) }
    }
    return names.count == all.count && names.count < 3
      ? KitWords.notKnown(names) : KitWords.notKnown(all.count, nil)
  }
}
