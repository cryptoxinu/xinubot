import Foundation
import XinuProtocol

extension Filter {
  /// Whether it holds a field against the ends of a range.
  var hasEnds: Bool { atLeast != nil || atMost != nil }
}

extension Block {
  /// The block with every row it has.
  var unfiltered: Block {
    switch self {
    case .list(var b):
      b.where = nil
      return .list(b)
    case .table(var b):
      b.where = nil
      return .table(b)
    default: return self
    }
  }
}

extension Rules {
  static func isEmpty(_ value: JSONValue?) -> Bool {
    switch value {
    case nil, .null, .string(""): true
    default: false
    }
  }

  /// -1, 0 or 1 where the two can be put in an order, else nil.
  static func compare(_ a: JSONValue?, _ b: JSONValue?) -> Int? {
    if isEmpty(a) || isEmpty(b) { return nil }
    if let x = Amount(a), let y = Amount(b) { return x.n < y.n ? -1 : x.n > y.n ? 1 : 0 }
    if let x = Moment(a), let y = Moment(b), (x.day == nil) == (y.day == nil) {
      return (x.instant - y.instant).signum()
    }
    return nil
  }

  static func fold(_ text: String) -> String {
    text.precomposedStringWithCanonicalMapping.lowercased()
  }

  static func same(_ a: JSONValue?, _ b: JSONValue?) -> Bool {
    if a == b { return true }
    if let x = a?.text, let y = b?.text { return fold(x) == fold(y) }
    return compare(a, b) == 0
  }

  static func matches(_ row: KitRow, _ f: Filter, _ state: KitState) -> Bool {
    // A choice is held as the list of what is chosen, also where only one can be.
    let held = row[f.field]
    let all: [JSONValue?] = if case .array(let list) = held { list } else { [held] }
    let v = all.count > 1 ? held : all.first ?? nil
    let has = { (one: JSONValue) in all.contains { same($0, one) } }
    let wanted = { (scalar: Scalar) in JSONValue(scalar) }
    if let set = f.set, set != (!isEmpty(v) && v != .bool(false)) { return false }
    if let x = f.is.map(wanted), !(has(x) || (x == .bool(false) && isEmpty(v))) { return false }
    if let x = f.not.map(wanted), has(x) { return false }
    if let list = f.oneOf, !list.contains(where: { has(wanted($0)) }) { return false }
    if let x = f.atLeast.map(wanted), compare(v, x) ?? -1 < 0 { return false }
    if let x = f.atMost.map(wanted), compare(v, x) ?? 1 > 0 { return false }
    guard let control = f.control else { return true }
    let chosen: [JSONValue]
    switch state[control] {
    case .array(let list): chosen = list
    case let one where isEmpty(one): chosen = []
    case .some(let one): chosen = [one]
    case nil: chosen = []
    }
    return chosen.isEmpty || chosen.contains { same(v, $0) }
  }

  /// Whether nobody can tell if a row passes: what stands there cannot be held against the ends that are asked for.
  static func isOpen(_ row: KitRow, _ filter: Filter, _ state: KitState) -> Bool {
    let ends = [filter.atLeast, filter.atMost].compactMap { $0.map { JSONValue($0) } }
    guard ends.contains(where: { compare(row[filter.field], $0) == nil }) else { return false }
    var rest = filter
    (rest.atLeast, rest.atMost) = (nil, nil)
    return matches(row, rest, state)
  }

  static func kept(
    _ rows: [KitRow], _ filter: Filter?, _ state: KitState, of block: Block?
  ) -> [KitRow] {
    guard let filter else { return rows }
    let judge = judged(block)
    return rows.filter { matches(judge($0), filter, state) }
  }

  /// The order of rows by a field; "-" before it puts the largest first. What has no value stands last.
  public static func sorted(_ rows: [KitRow], by: String) -> [Int] {
    let down = by.hasPrefix("-")
    let field = down ? String(by.dropFirst()) : by
    return rows.indices.sorted { a, b in
      let (x, y) = (rows[a][field], rows[b][field])
      if isEmpty(x) || isEmpty(y) { return isEmpty(x) == isEmpty(y) ? a < b : isEmpty(y) }
      let order = compare(x, y) ?? byText(text(x), text(y))
      if order == 0 { return a < b }
      return down ? order > 0 : order < 0
    }
  }

  private static func byText(_ a: String, _ b: String) -> Int {
    let (x, y) = (Array(fold(a).unicodeScalars), Array(fold(b).unicodeScalars))
    for (p, q) in zip(x, y) where p != q { return p.value < q.value ? -1 : 1 }
    return (x.count - y.count).signum()
  }
}
