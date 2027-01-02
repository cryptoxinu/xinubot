import Foundation
import XinuProtocol

/// What the host takes back of what stands on a device, the same as `daemon/src/views/state.ts` reads it. A bot may
/// take a control or an option out of a view at any time, and one value that has no place left would get every tap
/// refused.
extension Rules {
  private static let longestWords = 4000
  private static let longestName = 60
  /// Every thing of a full board, and the mark of each lane before its own.
  private static let longestOrder = 500
  private static let mostAnswers = 1000

  /// The state without what the view no longer has, and with every value inside what its control can hold now.
  static func fitting(_ view: KitView, _ state: KitState) -> KitState {
    let blocks = Dictionary(view.blocks.map { ($0.id, $0) }) { first, _ in first }
    var fits: KitState = [:]
    for (key, value) in state {
      // An id has no colon.
      let parts = key.split(separator: ":", omittingEmptySubsequences: false)
      guard parts.count <= 2, let block = blocks[String(parts[0])] else { continue }
      fits[key] = parts.count == 1 ? fitting(view, block, value) : aspect(String(parts[1]), value)
    }
    return fits
  }

  private static func fitting(_ view: KitView, _ block: Block, _ value: JSONValue) -> JSONValue? {
    switch block {
    case .slider, .stepper: return value.double == nil ? nil : held(view, block.id, value)
    case .choice(let choice) where choice.kind == .quiz: return isQuiz(value) ? value : nil
    case .choice(let choice):
      let list = if case .array(let list) = value { list } else { [value] }
      let known = list.filter { one in has(choice.options, one) }
      // Nothing chosen is a choice too, but not where all that was chosen is gone.
      if known.isEmpty, !list.isEmpty { return nil }
      return .array(choice.many == true ? known : Array(known.prefix(1)))
    case .picker(let picker):
      if value == .string("") { return value }
      let fits = picker.kind == .date ? isDay(value) : has(picker.options, value)
      return fits ? value : nil
    case .field: return value.text.map { .string(cut($0, to: longestWords)) }
    case .tabs(let tabs):
      return tabs.tabs.contains { same(value, .string($0.id ?? $0.title)) } ? value : nil
    default: return nil
    }
  }

  private static func aspect(_ name: String, _ value: JSONValue) -> JSONValue? {
    let fits =
      switch Aspect(rawValue: name) {
      case .sort: isShort(value, longestName + 1)
      case .where: filter(value).map { json($0) == value } ?? false
      case .order:
        if case .array(let ids) = value {
          ids.count <= longestOrder && ids.allSatisfy { isShort($0, longestName + 1) }
        } else {
          false
        }
      case .day: value == .string("") || isDay(value)
      case .new: value.flag != nil
      case nil: false
      }
    return fits ? value : nil
  }

  private static func has(_ options: [ChoiceOption]?, _ value: JSONValue) -> Bool {
    (options ?? []).contains { same(value, .string($0.id ?? $0.title)) }
  }

  private static func isDay(_ value: JSONValue) -> Bool {
    isShort(value, 10) && Moment(value)?.day != nil
  }

  private static func isShort(_ value: JSONValue, _ most: Int) -> Bool {
    value.text.map { $0.utf16.count <= most } ?? false
  }

  private static func isQuiz(_ value: JSONValue) -> Bool {
    guard case .object(let fields) = value, case .array(let answers)? = fields["answers"],
      answers.count <= mostAnswers, fields.keys.allSatisfy({ ["answers", "shown"].contains($0) }),
      fields["shown"].map({ $0.flag != nil }) ?? true
    else { return false }
    return answers.allSatisfy { if case .integer(let n) = $0 { n >= 0 } else { false } }
  }

  /// The beginning of a text, as the host counts its letters. No letter is cut in two.
  static func cut(_ text: String, to most: Int) -> String {
    guard text.utf16.count > most else { return text }
    var (end, count) = (text.startIndex, 0)
    while end < text.endIndex {
      let next = text.index(after: end)
      count += text[end..<next].utf16.count
      if count > most { break }
      end = next
    }
    return String(text[..<end])
  }

  // MARK: What other parts look at

  /// The controls that no rule of the view names. What stands in one of them changes nothing but the control itself.
  static func unnamed(_ view: KitView) -> Set<BlockId> {
    var named: Set<BlockId> = []
    let ask = { (filter: Filter?) in
      guard let filter else { return }
      named.insert(filter.field)
      if let control = filter.control { named.insert(control) }
    }
    let read = { (value: Value?) in
      guard case .worked(let worked)? = value else { return }
      ask(worked.where)
      if let block = worked.of?.block { named.insert(block) }
      named.formUnion(worked.standsOn)
      for case .part(let part)? in [worked.a, worked.b] { ask(part.where) }
    }
    read(view.aside)
    for block in view.blocks {
      ask(block.when)
      for value in block.values { read(value) }
      switch block {
      case .list(let list): ask(list.where)
      case .table(let table):
        ask(table.where)
        for part in table.columns.flatMap({ $0.parts ?? [] }) {
          if let control = part.control { named.insert(control) }
        }
      case .chart(let chart):
        named.formUnion([chart.range, chart.rows].compactMap(\.self))
      case .calendar(let calendar): if let rows = calendar.rows { named.insert(rows) }
      default: break
      }
    }
    for action in view.actions ?? [] { ask(action.does.onDevice?.where) }
    let free = view.blocks.filter { block in
      switch block {
      case .slider, .stepper, .picker, .field: true
      case .choice(let choice): choice.kind != .quiz
      default: false
      }
    }
    return Set(free.map(\.id)).subtracting(named)
  }
}

extension KitView {
  /// Whether some value of it is another one tomorrow.
  var countsDays: Bool {
    ([aside] + blocks.flatMap(\.values)).contains { value in
      if case .worked(let worked)? = value { worked.rule == .until } else { false }
    }
  }
}

extension Block {
  /// Every value of the block that a rule may stand in.
  fileprivate var values: [Value?] {
    switch self {
    case .stat(let b): [b.value, b.note, b.change, b.goal]
    case .list(let b): [b.aside] + b.rows.flatMap { [$0.end, $0.endNote] }
    case .chart(let b): [b.aside]
    case .table(let b): [b.aside]
    case .timeline(let b): [b.aside]
    case .calendar(let b): [b.aside]
    case .board(let b): [b.aside]
    case .media(let b): [b.aside]
    case .map(let b): [b.aside]
    case .tree(let b): [b.aside]
    case .drawing(let b): [b.aside]
    case .section(let b): [b.aside]
    default: []
    }
  }

  /// The acts that the block draws beside what they belong to. The events of a week and of a month are dots there, so
  /// their acts stand at the foot.
  var acts: [ViewActionId] {
    let all: [ViewActionId?] =
      switch self {
      case .button(let b): [b.action]
      case .stat(let b): [b.action]
      case .list(let b): [b.action] + b.rows.map(\.action)
      case .table(let b): [b.action] + b.rows.map(\.action)
      case .timeline(let b): [b.action] + b.events.map(\.action)
      case .calendar(let b): [b.action] + (b.kind == .day ? (b.events ?? []).map(\.action) : [])
      case .section(let b): [b.action]
      default: []
      }
    return all.compactMap(\.self)
  }
}
