import Foundation
import XinuProtocol

/// A row as rules, sorting and filters see it: its own fields and its cells side by side.
public typealias KitRow = JSONObject

/// What stands in the controls of a view, by the id of the control, and what a finger changed of a block, by
/// `<block>:<what>`.
public typealias KitState = JSONObject

extension JSONValue {
  public var text: String? {
    if case .string(let text) = self { text } else { nil }
  }

  public var flag: Bool? {
    if case .bool(let flag) = self { flag } else { nil }
  }

  public var double: Double? {
    switch self {
    case .integer(let whole): Double(whole)
    case .number(let number): number
    default: nil
    }
  }

  /// A whole number is kept as one, so that the same number is written the same way by the host and the app.
  init(_ number: Double) {
    self =
      number == number.rounded() && abs(number) < 9e15 ? .integer(Int64(number)) : .number(number)
  }

  init(_ scalar: Scalar) {
    switch scalar {
    case .flag(let flag): self = .bool(flag)
    case .number(let number): self = JSONValue(number)
    case .text(let text): self = .string(text)
    case .unknown(let other): self = other
    }
  }

  var isObject: Bool {
    switch self {
    case .array, .object: true
    default: false
    }
  }

  var asScalar: Scalar? {
    switch self {
    case .bool(let flag): .flag(flag)
    case .integer(let whole): .number(Double(whole))
    case .number(let number): .number(number)
    case .string(let text): .text(text)
    case .null, .array, .object: nil
    }
  }
}

extension Value {
  /// The value as it stands: what the bot gave, or what code has worked out.
  var plain: JSONValue? {
    switch self {
    case .text(let text): .string(text)
    case .number(let number): JSONValue(number)
    case .worked(let worked): worked.result.map { JSONValue($0) }
    case .unknown: nil
    }
  }
}

extension Block {
  public var id: BlockId {
    switch self {
    case .text(let b): b.id
    case .stat(let b): b.id
    case .chart(let b): b.id
    case .list(let b): b.id
    case .table(let b): b.id
    case .timeline(let b): b.id
    case .calendar(let b): b.id
    case .board(let b): b.id
    case .media(let b): b.id
    case .map(let b): b.id
    case .tree(let b): b.id
    case .drawing(let b): b.id
    case .choice(let b): b.id
    case .slider(let b): b.id
    case .stepper(let b): b.id
    case .picker(let b): b.id
    case .field(let b): b.id
    case .button(let b): b.id
    case .timer(let b): b.id
    case .section(let b): b.id
    case .columns(let b): b.id
    case .tabs(let b): b.id
    case .strip(let b): b.id
    case .leftOut(let b): b.id
    case .unknown(_, let raw): raw.field("id")?.text ?? ""
    }
  }

  /// When the block stands; nil is always.
  public var when: Filter? {
    switch self {
    case .text(let b): b.when
    case .stat(let b): b.when
    case .chart(let b): b.when
    case .list(let b): b.when
    case .table(let b): b.when
    case .timeline(let b): b.when
    case .calendar(let b): b.when
    case .board(let b): b.when
    case .media(let b): b.when
    case .map(let b): b.when
    case .tree(let b): b.when
    case .drawing(let b): b.when
    case .choice(let b): b.when
    case .slider(let b): b.when
    case .stepper(let b): b.when
    case .picker(let b): b.when
    case .field(let b): b.when
    case .button(let b): b.when
    case .timer(let b): b.when
    case .section(let b): b.when
    case .columns(let b): b.when
    case .tabs(let b): b.when
    case .strip(let b): b.when
    case .leftOut(let b): b.when
    case .unknown: nil
    }
  }
}

extension JSONValue {
  fileprivate func field(_ name: String) -> JSONValue? {
    if case .object(let fields) = self { fields[name] } else { nil }
  }
}

extension KitView {
  public func block(_ id: BlockId?) -> Block? {
    id.flatMap { id in blocks.first { $0.id == id } }
  }

  /// What each control holds before a finger has touched it.
  public var firstState: KitState {
    var state: KitState = [:]
    for block in blocks {
      switch block {
      case .slider(let b): state[b.id] = JSONValue(b.value)
      case .stepper(let b): state[b.id] = .integer(Int64(b.value))
      case .choice(let b) where b.kind != .quiz:
        state[b.id] = .array((b.value ?? []).map { .string($0) })
      case .picker(let b): if let value = b.value { state[b.id] = .string(value) }
      case .field(let b): if let value = b.value { state[b.id] = .string(value) }
      default: break
      }
    }
    return state
  }

  func standing(_ state: KitState) -> KitState {
    firstState.merging(state) { _, moved in moved }
  }

  /// The rows that rules read: those of the block without the totals among them (R-405).
  func counted(_ block: Block, state: KitState) -> [KitRow]? {
    switch block {
    case .list(var b):
      b.rows.removeAll { $0.isTotal == true }
      return rows(of: .list(b), state: state)
    case .table(var b):
      b.rows.removeAll { $0.isTotal == true }
      return rows(of: .table(b), state: state)
    default: return rows(of: block, state: state)
    }
  }

  /// The rows that this rule reads. The nights and the days of a date range are there without an event. A filter asks
  /// for events, as a range has nothing that it could judge.
  func ruled(_ block: Block, by worked: Worked, state: KitState) -> [KitRow]? {
    if case .calendar(let b) = block, worked.rule == .nights || worked.rule == .days,
      worked.where == nil, let from = b.from
    {
      return [["at": .string(from), "until": .string(b.to ?? from)]]
    }
    return counted(block, state: state)
  }

  /// Every row of a block as it is drawn; nil for a block that has none.
  public func rows(of block: Block, state: KitState) -> [KitRow]? {
    switch block {
    case .list(let b): Rules.kept(b.rows.map(\.row), b.where, state, of: block)
    case .table(let b): Rules.kept(b.rows.map(\.row), b.where, state, of: block)
    case .timeline(let b): b.events.map(\.row)
    case .calendar(let b): calendarRows(b, state)
    case .chart(let b):
      (b.x ?? []).enumerated().map { i, x in
        var row: KitRow = ["x": .string(x)]
        for series in b.series {
          let value = series.values.flatMap { i < $0.count ? $0[i].value : nil }
          row[series.name] = value.map { JSONValue($0) } ?? .null
        }
        return row
      }
    case .board(let b):
      b.lanes.flatMap { lane in
        lane.tokens.map { $0.row.merging(["lane": .string(lane.title)]) { $1 } }
      }
    case .tree(let b): b.nodes.map(\.row)
    case .map(let b): b.stops.map(\.row)
    case .media(let b): b.pictures.map(\.row)
    case .choice(let b): (b.options ?? []).map(\.row)
    case .picker(let b): (b.options ?? []).map(\.row)
    default: nil
    }
  }

  /// A calendar has the days it shows: of a day that day, of a week or a month what lies between its ends.
  private func calendarRows(_ b: CalendarBlock, _ state: KitState) -> [KitRow] {
    let all: [KitRow]
    switch b.rows == b.id ? nil : block(b.rows) {
    case .calendar(let from): all = (from.events ?? []).map(\.row)
    case .some(let from): all = (counted(from, state: state) ?? []).map(Rules.judged(from))
    case nil: all = b.events?.map(\.row) ?? b.values?.map(\.row) ?? []
    }
    let ends = b.kind == .day ? (b.day, b.day) : (b.from, b.to)
    let (low, high) = (Moment(ends.0)?.day, Moment(ends.1)?.day)
    return all.filter { row in
      guard let day = row.day else { return true }
      return low ?? day <= day && day <= high ?? day
    }
  }
}

extension KitRow {
  /// The day a row stands on, counted from 1970.
  var day: Int? {
    (Moment(self["at"]) ?? Moment(self["day"]) ?? Moment(self["date"]))?.day
  }

  fileprivate init(_ fields: [(String, JSONValue?)], cells: JSONObject? = nil) {
    self = [:]
    for case (let name, let value?) in fields { self[name] = value }
    if let cells { merge(cells) { $1 } }
  }
}

private func string(_ text: String?) -> JSONValue? { text.map { .string($0) } }
private func flag(_ value: Bool?) -> JSONValue? { value.map { .bool($0) } }
private func number(_ value: Double?) -> JSONValue? { value.map { JSONValue($0) } }

extension ListRow {
  var row: KitRow {
    KitRow(
      [
        ("id", string(id)), ("title", .string(title)), ("detail", string(detail)),
        ("end", end?.plain),
        ("endNote", endNote?.plain), ("done", flag(done)), ("state", string(state?.rawValue)),
        ("at", string(at)),
        ("until", string(until)), ("readAt", string(readAt)), ("emoji", string(emoji)),
        ("letters", string(letters)),
        ("picture", string(picture)), ("group", string(group)), ("tag", string(tag)),
        ("pick", flag(pick)), ("isTotal", flag(isTotal)),
        ("keep", flag(keep)), ("action", string(action)),
      ], cells: cells)
  }
}

extension TableRow {
  var row: KitRow {
    KitRow(
      [
        ("id", string(id)), ("readAt", string(readAt)), ("group", string(group)),
        ("tag", string(tag)),
        ("state", string(state?.rawValue)),
        ("pick", flag(pick)), ("keep", flag(keep)), ("isTotal", flag(isTotal)),
        ("action", string(action)),
      ], cells: cells)
  }
}

extension TimelineEvent {
  var row: KitRow {
    KitRow([
      ("id", string(id)), ("at", string(at)), ("until", string(until)), ("day", string(day)),
      ("title", .string(title)), ("detail", string(detail)), ("state", string(state?.rawValue)),
      ("leg", string(leg)), ("tag", string(tag)), ("keep", flag(keep)), ("action", string(action)),
    ])
  }
}

extension CalendarEvent {
  var row: KitRow {
    KitRow([
      ("id", string(id)), ("at", .string(at)), ("until", string(until)), ("title", .string(title)),
      ("detail", string(detail)), ("pick", flag(pick)), ("action", string(action)),
    ])
  }
}

extension DayValue {
  var row: KitRow { ["day": .string(day), "value": JSONValue(value)] }
}

extension Token {
  var row: KitRow {
    KitRow(
      [
        ("id", string(id)), ("title", .string(title)), ("emoji", string(emoji)),
        ("letters", string(letters)),
        ("pick", flag(pick)),
      ], cells: cells)
  }
}

extension TreeNode {
  var row: KitRow {
    KitRow([
      ("id", .string(id)), ("title", string(title)), ("detail", string(detail)), ("to", string(to)),
      ("round", string(round)), ("done", flag(done)), ("pick", flag(pick)),
    ])
  }
}

extension Stop {
  var row: KitRow {
    KitRow([
      ("id", string(id)), ("title", .string(title)), ("place", string(place)), ("lat", number(lat)),
      ("lon", number(lon)), ("at", string(at)), ("state", string(state?.rawValue)),
    ])
  }
}

extension Picture {
  var row: KitRow {
    KitRow([("blob", .string(blob)), ("caption", string(caption)), ("alt", string(alt))])
  }
}

extension ChoiceOption {
  var row: KitRow {
    KitRow([
      ("id", string(id)), ("title", .string(title)), ("state", string(state?.rawValue)),
      ("detail", string(detail)),
    ])
  }
}
