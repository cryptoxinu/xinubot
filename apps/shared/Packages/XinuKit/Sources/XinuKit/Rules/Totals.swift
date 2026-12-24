import XinuProtocol

/// What stands at the foot of a column.
struct Total: Equatable {
  /// Nil where the cells do not add up to one number.
  var amount: Amount?
  /// Rows that do not say.
  var missing = 0
}

extension Rules {
  /// The sum of a column over the rows that stand now, by the same rule as every other sum of a view.
  static func total(_ view: KitView, _ table: TableBlock, of key: String, state: KitState) -> Total
  {
    let rows = standing(view, .table(table), state: state).map(\.row)
    let sum = Worked(rule: .sum, of: RowsRef(block: table.id, field: key))
    guard let found = try? workOut(sum, rows, state), case .number(let n) = found.result else {
      return Total()
    }
    return Total(amount: Amount(n: n, unit: found.unit), missing: found.missing)
  }
}
