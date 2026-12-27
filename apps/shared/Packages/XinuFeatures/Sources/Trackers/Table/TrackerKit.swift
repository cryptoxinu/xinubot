import Foundation
import XinuCards
import XinuKit
import XinuProtocol

/// The rows of a tracker as a view of the kit, so that a tracker looks like every other table of the app.
enum TrackerKit {
  static let open = "open"
  /// How many rows are drawn before the owner asks for more.
  static let step = 100

  static func view(_ copy: TrackerCopy, _ choice: TrackerChoice, _ rows: [TrackerRow]) -> KitView {
    let fields = copy.columns(choice)
    let columns = fields.enumerated().map { place, field in
      Column(key: "c\(place)", title: TrackerWords.field(field.name), kind: kind(field.type))
    }
    let table = TableBlock(
      id: "rows", columns: columns,
      rows: rows.map { row in
        var cells: JSONObject = [:]
        for (column, field) in zip(columns, fields) {
          cells[column.key] = cell(field, row, copy)
        }
        // The first column names the row and never scrolls away. A row without one is named by its key.
        if let first = columns.first, cells[first.key] == nil {
          cells[first.key] = .string(copy.name(of: row))
        }
        return TableRow(
          id: row.id, cells: cells, tag: TrackerWords.tag(row.origin), action: open)
      })
    return KitView(
      id: "vw_tracker", rev: 1, title: Words.space(copy.head.slug), lead: "rows",
      blocks: [.table(table)],
      actions: [
        Action(id: open, label: String(localized: "Open this row"), does: Does(step: open))
      ])
  }

  /// Numbers, amounts and days stay what they are, so that the kit writes them alike and puts them under each other.
  private static func cell(_ field: TrackerField, _ row: TrackerRow, _ copy: TrackerCopy)
    -> JSONValue?
  {
    let value = row.data[field.name]
    switch field.type {
    case .number: if TrackerOrder.figure(value) != nil { return value }
    case .money: if let money = TrackerMoney(value) { return .string(money.plain) }
    case .date:
      if case .string(let day)? = value, PlaceTime.date("\(day)T00:00") != nil { return value }
    default: break
    }
    return copy.value(field, of: row).map(JSONValue.string)
  }

  private static func kind(_ type: TrackerField.TypeName) -> Column.Kind {
    switch type {
    case .number: .number
    case .money: .money
    case .date: .date
    default: .text
    }
  }
}
