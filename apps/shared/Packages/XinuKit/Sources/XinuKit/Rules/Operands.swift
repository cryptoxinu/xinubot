import Foundation
import XinuProtocol

/// What stands in the controls, and the date of the owner's day.
struct Held {
  var state: KitState
  var today: String?
}

/// One side of a rule over two values: its value, or none where the rows do not say.
private struct Side {
  var value: Scalar?
  var unit = ""
  var missing = 0

  init() {}
  init(missing: Int) { self.missing = missing }

  init(_ value: JSONValue?, unit: String = "", missing: Int = 0) {
    let amount = Amount(value)
    self.value = amount.map { .number($0.n) } ?? .text(Rules.text(value))
    self.unit = amount.map { $0.unit.isEmpty ? unit : $0.unit } ?? ""
    self.missing = missing
  }
}

extension Worked {
  var isOfTwo: Bool { [.left, .per, .until].contains(rule) }

  /// The blocks that a value of two sides stands on.
  var standsOn: [String] {
    [a, b].compactMap { side in
      switch side {
      case .text(let name): name.prefix { $0 != "." }.description
      case .part(let part): part.of.block
      default: nil
      }
    }
  }
}

/// What code works out of two values: `left`, `per` and `until`. Each side is a number, a date, a block that holds one
/// value, a cell, or a rule over rows.
extension Rules {
  static func fillOfTwo(
    _ view: KitView, _ asked: Worked, _ path: String, _ held: Held, _ faults: inout [DeriveFault]
  ) -> Worked {
    var w = asked
    (w.result, w.total, w.missing) = (nil, nil, nil)
    var at = "a"
    do throws(Failed) {
      let a = try side(view, asked.a, held.state)
      if asked.rule == .until {
        guard let value = a.value else { return w.with(missing: a.missing) }
        guard let day = Moment.day(JSONValue(value))?.day else { throw Failed(code: .noDates) }
        // Without a clock what was worked out last still stands.
        guard let today = Moment.day(held.today.map { .string($0) })?.day else { return asked }
        w.result = .number(Double(day - today))
        return w
      }
      at = "b"
      let b = try side(view, asked.b, held.state)
      w = w.with(missing: a.missing + b.missing)
      guard let first = a.value, let second = b.value else { return w }
      at = "a"
      guard case .number(let x) = first else { throw Failed(code: .noNumbers) }
      at = "b"
      guard case .number(let y) = second else { throw Failed(code: .noNumbers) }
      var unit = a.unit.isEmpty ? b.unit : a.unit
      if asked.rule == .per {
        if y == 0 { return w }
        guard Amount.holds(x / y) else { throw Failed(code: .tooLarge) }
        w.result = .number(tidy(x / y))
        unit = perUnit(a.unit, b.unit)
      } else {
        if !a.unit.isEmpty, !b.unit.isEmpty, Amount.canonical(a.unit) != Amount.canonical(b.unit) {
          throw Failed(code: .mixedUnits)
        }
        guard Amount.holds(x - y) else { throw Failed(code: .tooLarge) }
        w.result = .number(tidy(x - y))
      }
      w.unit = asked.unit ?? (unit.isEmpty ? nil : unit)
      return w
    } catch {
      faults.append(DeriveFault(path: "\(path).\(at)", code: error.code))
      (w.result, w.missing, w.unit) = (nil, nil, asked.unit)
      return w
    }
  }

  private static func side(_ view: KitView, _ operand: Operand?, _ state: KitState) throws(Failed)
    -> Side
  {
    switch operand {
    case nil, .unknown: throw Failed(code: .noSuchValue)
    case .number(let n):
      guard Amount.holds(n) else { throw Failed(code: .tooLarge) }
      return Side(JSONValue(n))
    case .part(let part): return try side(view, part, state)
    case .text(let name):
      if let block = view.block(name) { return try side(block, state) }
      if let cell = cell(view, name) {
        guard cell.rows.contains(where: { $0[cell.field] != nil }) else {
          throw Failed(code: .noSuchField)
        }
        let value = cell.row[cell.field]
        if isEmpty(value) { return Side(missing: 1) }
        if Amount.isTooLarge(value) { throw Failed(code: .tooLarge) }
        var isPart = false
        if case .table(let table) = cell.block {
          isPart = self.isPart(table, cell.row, cell.field)
        }
        return Side(value, unit: unit(of: cell.field, in: cell.block), missing: isPart ? 1 : 0)
      }
      if Amount.isTooLarge(.string(name)) { throw Failed(code: .tooLarge) }
      guard Amount(.string(name)) != nil || Moment.day(.string(name)) != nil else {
        throw Failed(code: .noSuchValue)
      }
      return Side(.string(name))
    }
  }

  private static func side(_ block: Block, _ state: KitState) throws(Failed) -> Side {
    switch block {
    case .slider(let b): return Side(state[b.id] ?? JSONValue(b.value), unit: b.unit ?? "")
    case .stepper(let b):
      return Side(state[b.id] ?? .integer(Int64(b.value)), unit: b.unit ?? "")
    case .picker(let b):
      let held = state[b.id] ?? b.value.map { .string($0) }
      return isEmpty(held) ? Side(missing: 1) : Side(held)
    case .stat(let b):
      guard case .worked(let w) = b.value else { return Side(b.value.plain, unit: b.unit ?? "") }
      guard let result = w.result else { return Side(missing: w.missing ?? 0) }
      return Side(JSONValue(result), unit: w.unit ?? b.unit ?? "", missing: w.missing ?? 0)
    default: throw Failed(code: .noSuchValue)
    }
  }

  private static func side(_ view: KitView, _ part: Part, _ state: KitState) throws(Failed) -> Side
  {
    let w = Worked(
      rule: part.rule, of: part.of, where: part.where, show: part.show,
      as: part.as.flatMap { Worked.As(rawValue: $0.rawValue) })
    if w.isOfTwo { throw Failed(code: .noSuchValue) }
    guard let block = view.block(part.of.block), let rows = view.rows(of: block, state: state)
    else { throw Failed(code: .noSuchRows) }
    let got = try workOut(w, rows, state, block)
    guard let result = got.result else { return Side(missing: got.missing) }
    // What the number counts, where the rows name no unit.
    let named: [Rule: String] = [.nights: "nights", .days: "days", .booked: "min"]
    let unit = got.unit.isEmpty ? named[part.rule] ?? "" : got.unit
    return Side(JSONValue(result), unit: unit, missing: got.missing)
  }

  /// The block, the row and the field that "shops.r1.cost" names. A row is named by its id, else by its title.
  private static func cell(_ view: KitView, _ name: String) -> (
    block: Block, rows: [KitRow], row: KitRow, field: String
  )? {
    guard let first = name.firstIndex(of: "."), let last = name.lastIndex(of: "."),
      let found = view.block(String(name[..<first]))
    else { return nil }
    var block = found
    var title = "title"
    switch found {
    case .list(var b):
      b.where = nil
      block = .list(b)
    case .table(var b):
      b.where = nil
      block = .table(b)
      title = b.columns.first?.key ?? title
    default: break
    }
    let rows = view.rows(of: block, state: view.firstState) ?? []
    let wanted = first == last ? "" : String(name[name.index(after: first)..<last])
    let only = first == last && rows.count == 1 ? rows.first : nil
    let row =
      only ?? rows.first { text($0["id"]) == wanted } ?? rows.first { text($0[title]) == wanted }
    return row.map { (found, rows, $0, String(name[name.index(after: last)...])) }
  }

  /// "EUR per night"; and money over money a month is months.
  static func perUnit(_ a: String, _ b: String) -> String {
    let (x, y) = (Amount.canonical(a), Amount.canonical(b))
    if let each = y.wholeMatch(of: /(\S+?)\s?(?:\/|\s(?:an?|per|each)\s)\s?(\S+)/),
      Amount.canonical(String(each.1)) == x
    {
      return each.2.hasSuffix("s") ? String(each.2) : "\(each.2)s"
    }
    if y.isEmpty { return x }
    if x == y { return "" }
    var one = y
    if y == "people" {
      one = "person"
    } else if y.count > 2, y.hasSuffix("s"), !y.hasSuffix("ss") {
      one.removeLast()
    }
    return "\(x) per \(one)".trimmingCharacters(in: .whitespaces)
  }
}

extension Worked {
  fileprivate func with(missing: Int) -> Worked {
    var w = self
    w.missing = missing == 0 ? nil : missing
    return w
  }
}
