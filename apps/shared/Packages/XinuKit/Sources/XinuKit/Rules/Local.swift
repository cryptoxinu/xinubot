import Foundation
import XinuProtocol

/// Where a quiz stands. The state of it is the numbers of the options chosen, in the order the questions came.
public struct Quiz: Equatable, Sendable, Codable {
  /// The question that is shown, or nil when all are answered right.
  public var question: Int?
  /// The option chosen for it, or nil while it waits.
  public var chosen: Int?
  /// The place in the queue, and how many questions there are.
  public var place: Int
  public var of: Int
  public var right: Int
  public var toRepeat: Int
}

/// The closed list of what a finger changes in a view with no host and no model.
extension Rules {
  public enum Aspect: String, CaseIterable, Sendable { case sort, `where`, order, day, new }

  /// The name under which the state holds what was changed of a block.
  public static func key(_ block: BlockId, _ what: Aspect) -> String { "\(block):\(what.rawValue)" }

  /// An order that is the same on both apps for the same seed: by the FNV-1a hash of "seed:id".
  public static func shuffled(_ ids: [String], seed: Int) -> [String] {
    let hash = { (text: String) in
      text.utf8.reduce(UInt32(0x811c_9dc5)) { ($0 ^ UInt32($1)) &* 0x0100_0193 }
    }
    return ids.enumerated().map { (hash("\(seed):\($1)"), $0, $1) }.sorted {
      ($0.0, $0.1) < ($1.0, $1.1)
    }.map(\.2)
  }

  /// Where a slider stands, in words: its scale is split evenly among them.
  public static func word(_ slider: SliderBlock, _ value: Double) -> String? {
    guard let words = slider.words, !words.isEmpty else { return nil }
    let part = slider.max > slider.min ? (value - slider.min) / (slider.max - slider.min) : 0
    return words[min(words.count - 1, max(0, whole((part * Double(words.count)).rounded(.down))))]
  }

  /// How strong a day of a month is tinted, 1 to 4. A day that is only marked has the strongest.
  public static func tint(_ value: Double?, max most: Double) -> Int {
    guard let value else { return 4 }
    if value <= 0 || most <= 0 { return 0 }
    return min(4, max(1, whole((value / most * 4).rounded(.up))))
  }

  /// The first point of a chart that a span shows, such as "1w" or "3m", counted back from the last.
  public static func first(_ x: [String], span: String) -> Int {
    guard let found = span.wholeMatch(of: /([0-9]+)([dwmy])/), let count = Int(found.1),
      let last = Moment(x.last), last.day != nil
    else { return 0 }
    let from =
      last.instant - min(count, 1_000_000)
      * (["d": 1, "w": 7, "m": 30, "y": 365][String(found.2)] ?? 0) * 1440
    return x.firstIndex { Moment($0).map { $0.instant >= from } ?? false } ?? 0
  }

  /// The first point that a chart shows, by the control that sets its range.
  public static func first(of chart: ChartBlock, state: KitState) -> Int {
    switch chart.range.flatMap({ state[$0] }) {
    case .array(let list): first(chart.x ?? [], span: list.first?.text ?? "")
    case .some(let one): first(chart.x ?? [], span: one.text ?? "")
    case nil: 0
    }
  }

  /// At most `max` points of a long line: the first, the last, and the lowest and highest of each stretch between.
  public static func thinned(_ values: [Double?], max most: Int = 400) -> [Int] {
    if values.count <= most { return Array(values.indices) }
    let parts = (most - 2) / 2
    let inner = values.count - 2
    var kept: Set<Int> = [0, values.count - 1]
    for p in 0..<parts {
      var (low, high): (Int?, Int?) = (nil, nil)
      for i in (1 + p * inner / parts)..<(1 + (p + 1) * inner / parts) {
        guard let v = values[i] else { continue }
        if low.map({ v < values[$0] ?? 0 }) ?? true { low = i }
        if high.map({ v > values[$0] ?? 0 }) ?? true { high = i }
      }
      if let low, let high { kept.formUnion([low, high]) }
    }
    return kept.sorted()
  }

  private static func quizState(_ state: KitState, _ id: BlockId) -> (answers: [Int], shown: Bool) {
    guard case .object(let held) = state[id] else { return ([], false) }
    var answers: [Int] = []
    if case .array(let list) = held["answers"] {
      answers = list.compactMap { $0.double.map(whole) }
    }
    return (answers, held["shown"] == .bool(true))
  }

  private static func quizState(_ answers: [Int], shown: Bool) -> JSONValue {
    .object(["answers": .array(answers.map { .integer(Int64($0)) }), "shown": .bool(shown)])
  }

  /// A question missed comes back after the last one.
  public static func quiz(_ block: ChoiceBlock, state: KitState) -> Quiz {
    let questions = block.questions ?? []
    let (answers, shown) = quizState(state, block.id)
    var queue = Array(questions.indices)
    var (right, missed) = (0, 0)
    for (i, option) in answers.prefix(1000).enumerated() where i < queue.count {
      let question = questions[queue[i]]
      let again = i >= questions.count
      if question.options.indices.contains(option), question.options[option] == question.right {
        right += 1
        if again { missed -= 1 }
      } else {
        queue.append(queue[i])
        if !again { missed += 1 }
      }
    }
    let at = shown ? answers.count - 1 : answers.count
    return Quiz(
      question: queue.indices.contains(at) ? queue[at] : nil, chosen: shown ? answers.last : nil,
      place: min(at + 1, questions.count), of: questions.count, right: right, toRepeat: missed)
  }

  public static func answered(_ block: ChoiceBlock, state: KitState, option: Int) -> KitState {
    let (answers, shown) = quizState(state, block.id)
    if shown || quiz(block, state: state).question == nil { return state }
    return state.merging([block.id: quizState(answers + [option], shown: true)]) { $1 }
  }

  /// What a tap of the class `local` makes of the state. `open` and `copy` are the app's own and change nothing.
  public static func tapped(_ view: KitView, state: KitState, op: LocalOp, seed: Int = 0)
    -> KitState
  {
    guard let block = view.block(op.block) else { return state }
    var after = state
    let toggle = { (key: String, value: JSONValue) in after[key] = after[key] == value ? nil : value
    }
    switch op.op {
    case .sort: if let field = op.field { toggle(key(block.id, .sort), .string(field)) }
    case .filter: if let filter = op.where { toggle(key(block.id, .where), json(filter)) }
    case .show:
      guard let to = op.to.map({ JSONValue($0) }) else { break }
      if case .tabs = block { after[block.id] = to }
      if case .calendar = block { after[key(block.id, .day)] = to }
    case .set: if let to = op.to { after[block.id] = held(view, block.id, JSONValue(to)) }
    case .reset: return reset(view, state, block, empty: op.to == .text("empty"))
    case .shuffle:
      if let ids = ids(block) {
        after[key(block.id, .order)] = .array(shuffled(ids, seed: seed).map { .string($0) })
      }
    case .next:
      if case .choice = block {
        after[block.id] = quizState(quizState(state, block.id).answers, shown: false)
      }
    case .open, .copy, .unknown: break
    }
    return after
  }

  /// A value as the control holds it: a number inside its ends, and of a choice the list of what is chosen.
  public static func held(_ view: KitView, _ id: BlockId, _ value: JSONValue) -> JSONValue {
    let (low, high, step, now): (Double?, Double?, Double, Double)
    switch view.block(id) {
    case .slider(let b): (low, high, step, now) = (b.min, b.max, b.step ?? 0, b.value)
    case .stepper(let b):
      (low, high, step, now) = (b.min.map(Double.init), b.max.map(Double.init), 1, Double(b.value))
    case .choice(let b) where b.kind != .quiz:
      if case .array = value { return value }
      return .array(isEmpty(value) ? [] : [value])
    default: return value
    }
    let n = Amount(value)?.n ?? now
    let from = low ?? 0
    let stepped = step > 0 ? from + half((n - from) / step) * step : n
    return JSONValue(min(high ?? .infinity, max(low ?? -.infinity, tidy(stepped))))
  }

  /// A chip tapped: one of a few, or one more of several. A second tap takes it back where that leaves something to say.
  public static func chosen(_ block: ChoiceBlock, state: KitState, option: String) -> KitState {
    let list: [JSONValue]
    switch state[block.id] {
    case .array(let held): list = held
    case .some(let one): list = [one]
    case nil: list = (block.value ?? []).map { .string($0) }
    }
    let there = list.contains { same($0, .string(option)) }
    var after = state
    if block.many == true {
      after[block.id] = .array(
        there ? list.filter { !same($0, .string(option)) } : list + [.string(option)])
    } else {
      after[block.id] = .array(there && block.kind == .chips ? [] : [.string(option)])
    }
    return after
  }

  private static func ids(_ block: Block) -> [String]? {
    switch block {
    case .board(let b): b.lanes.flatMap { $0.tokens.map { $0.id ?? $0.title } }
    case .drawing(let b): b.shapes.filter { $0.kind == .seat }.map { $0.id ?? $0.title ?? "" }
    case .list(let b): b.rows.enumerated().map { $1.id ?? String($0) }
    case .table(let b): b.rows.enumerated().map { $1.id ?? String($0) }
    default: nil
    }
  }

  /// Back to what was sent, or for "Add another" to a form with nothing in it.
  private static func reset(_ view: KitView, _ state: KitState, _ block: Block, empty: Bool)
    -> KitState
  {
    var ids = [block.id]
    if case .section(let b) = block { ids += b.blocks }
    let keys = Set(ids.flatMap { id in [id] + Aspect.allCases.map { key(id, $0) } })
    var after = state.filter { !keys.contains($0.key) }
    if !empty { return after }
    for case let b in view.blocks where ids.contains(b.id) {
      switch b {
      case .choice: after[b.id] = .array([])
      case .slider(let s): after[b.id] = JSONValue(s.min)
      case .stepper(let s): after[b.id] = .integer(Int64(s.min ?? 0))
      case .field, .picker: after[b.id] = .string("")
      default: break
      }
    }
    after[key(block.id, .new)] = .bool(true)
    return after
  }

  static func json(_ filter: Filter) -> JSONValue {
    var fields: JSONObject = ["field": .string(filter.field)]
    fields["is"] = filter.is.map { JSONValue($0) }
    fields["not"] = filter.not.map { JSONValue($0) }
    fields["oneOf"] = filter.oneOf.map { .array($0.map { JSONValue($0) }) }
    fields["atLeast"] = filter.atLeast.map { JSONValue($0) }
    fields["atMost"] = filter.atMost.map { JSONValue($0) }
    fields["control"] = filter.control.map { .string($0) }
    fields["set"] = filter.set.map { .bool($0) }
    return .object(fields)
  }

  static func filter(_ value: JSONValue?) -> Filter? {
    guard case .object(let fields) = value, let field = fields["field"]?.text else { return nil }
    var filter = Filter(field: field)
    filter.is = fields["is"]?.asScalar
    filter.not = fields["not"]?.asScalar
    if case .array(let list) = fields["oneOf"] { filter.oneOf = list.compactMap(\.asScalar) }
    filter.atLeast = fields["atLeast"]?.asScalar
    filter.atMost = fields["atMost"]?.asScalar
    filter.control = fields["control"]?.text
    filter.set = fields["set"]?.flag
    return filter
  }
}
