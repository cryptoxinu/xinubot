import Foundation
import XinuProtocol

/// What the sums inside the rows of a block lack: an empty cell is not known, and never 0 (R-405). A sum of sums lacks
/// what these lack, and a column that `of` names twice is a part of it once.
struct Lacks {
  /// The sums in the order of their columns, and what each is of.
  private let sums: [String]
  private let parts: [String: [String]]

  init(_ table: TableBlock) { self.init(.table(table)) }

  init(_ block: Block?) {
    let columns = if case .table(let table) = block { table.columns } else { [Column]() }
    var (seen, sums, parts) = (Set<String>(), [String](), [String: [String]]())
    // Of two columns with one key the first counts, as wherever a column is looked up.
    for column in columns where seen.insert(column.key).inserted {
      let of = column.partsOnce
      if column.kind != .sum || of.isEmpty { continue }
      sums.append(column.key)
      parts[column.key] = of
    }
    (self.sums, self.parts) = (sums, parts)
  }

  func isSum(_ key: String) -> Bool { parts[key] != nil }

  func of(_ row: KitRow) -> RowLacks { RowLacks(row, parts) }

  /// A row as it is ranked, filtered and drawn by its numbers: a sum that lacks a part stands there like an empty cell,
  /// or a row would win by what nobody knows of it. Only a sum over the rows still counts it, and says that it is not
  /// whole.
  func judge(_ row: KitRow) -> KitRow {
    if sums.isEmpty { return row }
    var (lacks, judged) = (of(row), row)
    for key in sums where lacks.isPart(key) { judged[key] = .null }
    return judged
  }
}

/// The same for one row. Each column is worked out once, however many sums stand on it.
struct RowLacks {
  /// How often a column was asked for: never more than once for each name in an `of`, and once for each question.
  private(set) var steps = 0
  private let row: KitRow
  private let parts: [String: [String]]
  private var known: [String: [String]] = [:]

  fileprivate init(_ row: KitRow, _ parts: [String: [String]]) {
    (self.row, self.parts) = (row, parts)
  }

  /// The columns without a number that this one stands on, itself among them. None where it is whole.
  mutating func lacked(_ key: String) -> [String] {
    steps += 1
    if let known = known[key] { return known }
    // A sum that stands on itself lacks nothing by that.
    known[key] = []
    var lacked: [String] = []
    for part in parts[key] ?? [] {
      for name in self.lacked(part) where !lacked.contains(name) { lacked.append(name) }
    }
    if lacked.isEmpty, Amount(row[key]) == nil { lacked = [key] }
    known[key] = lacked
    return lacked
  }

  /// Whether a number in the row is the sum of only a part of what it is of.
  mutating func isPart(_ key: String) -> Bool {
    parts[key] != nil && !Rules.isEmpty(row[key]) && !lacked(key).isEmpty
  }
}

extension Column {
  /// The columns that this one stands on, each once.
  var partsOnce: [String] {
    var seen = Set<String>()
    return (of ?? []).filter { seen.insert($0).inserted }
  }
}

extension Rules {
  static func judged(_ block: Block?) -> (KitRow) -> KitRow { Lacks(block).judge }

  /// "fees not known": what the sums of these columns lack in a row; nil where each of them is whole. A word in the cell
  /// is said as it stands, and then why the row is not among the ranked ones: "fees included, not ranked". `sort` is the
  /// order that stands now.
  static func sayLack(
    _ table: TableBlock, _ row: KitRow, _ keys: [String], sort: String? = nil
  ) -> String? {
    let all = lacked(table, row, keys)
    if all.isEmpty { return nil }
    let name = { (key: String) in table.columns.first { $0.key == key }.flatMap { thing($0.title) }
    }
    let words = all.filter { !isEmpty(row[$0]) }
    let unknown = all.filter { isEmpty(row[$0]) }
    let names = unknown.compactMap(name)
    var said = words.map { key in
      [name(key), word(row[key])].compactMap(\.self).joined(separator: " ")
    }
    if names.count < unknown.count || names.count > 2 {
      said.append(KitWords.notKnown(unknown.count, nil))
    } else if !names.isEmpty {
      said.append(KitWords.notKnown(names))
    }
    var lacks = Lacks(table).of(row)
    if !words.isEmpty, rankedBy(table, sort).contains(where: { lacks.isPart($0) }) {
      said.append(KitWords.notRanked)
    }
    return said.joined(separator: ", ")
  }

  /// The columns without a number that the sums of these columns stand on.
  static func lacked(_ table: TableBlock, _ row: KitRow, _ keys: [String]) -> [String] {
    var lacks = Lacks(table).of(row)
    var all: [String] = []
    for key in keys where lacks.isPart(key) {
      all += lacks.lacked(key).filter { !all.contains($0) }
    }
    return all
  }

  /// The columns that the rows of a table are ranked by.
  private static func rankedBy(_ table: TableBlock, _ sort: String?) -> [String] {
    let by = (sort ?? table.sort).map { $0.hasPrefix("-") ? String($0.dropFirst()) : $0 }
    let scores = table.columns.filter { $0.kind == .score }.flatMap { $0.parts ?? [] }
    return [by].compactMap(\.self) + scores.map(\.field)
  }

  private static let mostOfAWord = 40
  /// What stands in a cell in place of a number: "included", "yes".
  private static func word(_ value: JSONValue?) -> String {
    if let flag = value?.flag { return (flag ? KitWords.yes : KitWords.no).lowercased() }
    let said = text(value).trimmingCharacters(in: .whitespacesAndNewlines)
    let letters = said.unicodeScalars
    if letters.count <= mostOfAWord { return said }
    return String(String.UnicodeScalarView(letters.prefix(mostOfAWord))) + "\u{2026}"
  }
}
