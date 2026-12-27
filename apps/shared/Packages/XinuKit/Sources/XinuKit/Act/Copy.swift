import Foundation
import XinuProtocol

/// A view as plain words, for "Copy".
enum KitCopy {
  @MainActor static func words(of model: KitModel, block id: BlockId?) -> String {
    let clock = Clock(now: .now, locale: .current, calendar: .current, timeZone: .current)
    let blocks = model.view.blocks.filter { (id == nil || $0.id == id) && model.stands($0) }
    return ([id == nil ? model.view.title : nil] + blocks.map { words($0, clock, in: model.view) })
      .compactMap(
        \.self
      )
      .filter { !$0.isEmpty }.joined(separator: "\n\n")
  }

  private static func words(_ block: Block, _ clock: Clock, in view: KitView) -> String? {
    switch block {
    case .text(let block): [block.strong, block.text].compactMap(\.self).joined(separator: " ")
    case .stat(let block): StatWords(block, clock, in: view).spoken
    case .chart(let block): ChartWords(block, clock).spoken
    case .list(let block): list(block, clock, in: view)
    case .table(let block): table(TableWords(block, clock))
    case .timeline(let block):
      lines(block.title, EventWords.all(block.events, current: block.current, clock).map(\.spoken))
    default: block.asList.map { list($0, clock, in: view, withGroups: true) }
    }
  }

  /// `withGroups`: the name of a group stands over its rows, as a lane does over what is in it.
  private static func list(
    _ block: ListBlock, _ clock: Clock, in view: KitView, withGroups: Bool = false
  ) -> String {
    var lines: [String] = []
    var group: String?
    for row in block.rows {
      if withGroups, let name = row.group, name != group { lines.append(name) }
      group = row.group
      let end = row.end?.amount(unit: block.unit, clock, in: view)
      lines.append(
        [row.title, block.detail(row), end].compactMap(\.self).joined(separator: "\t"))
    }
    return Self.lines(block.title, lines)
  }

  /// Each number has its unit, so only a currency that nobody gave stands in the head.
  private static func table(_ words: TableWords) -> String {
    let columns = words.block.columns
    let heads = columns.map { words.isUnsaid($0) ? words.head($0) : $0.title }
    let rows = words.block.rows.map { row in
      columns.map { column in
        let cell = words.cell(row, column, withUnit: true) ?? ""
        return words.lack(row, [column]).map { "\(cell) (\($0))" } ?? cell
      }.joined(separator: "\t")
    }
    return lines(heads.joined(separator: "\t"), rows)
  }

  private static func lines(_ title: String?, _ rows: [String]) -> String {
    ([title].compactMap(\.self) + rows).joined(separator: "\n")
  }
}
