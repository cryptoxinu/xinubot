import Look
import XinuProtocol

/// Where each part of a view stands in each place. Code decides it; a view only says what leads.
@MainActor
struct Compose {
  private let model: KitModel
  private let view: KitView
  /// Only what the card shows, and not the rest of the page.
  private let isShort: Bool

  init(_ model: KitModel, isShort: Bool = false) {
    self.model = model
    self.isShort = isShort
    view = model.view
  }

  /// The parts that no other part places. What a card warns of is seen on the page too: where it stands under a tab that
  /// is not open, it stands over the tabs.
  var top: [Block] {
    own.flatMap { block in
      if case .tabs(let tabs) = block { hiddenWarnings(tabs) + [block] } else { [block] }
    }
  }

  private var own: [Block] {
    isShort ? Rules.cardBlocks(view, state: model.ruling).compactMap(view.block) : all
  }

  /// Whether a page that the owner made simpler leaves out anything.
  var hasRest: Bool {
    let shown = Set(Rules.cardBlocks(view, state: model.ruling))
    return !all.allSatisfy { shown.contains($0.id) }
  }

  private var all: [Block] {
    let placed = Set(view.blocks.flatMap(\.inside))
    return view.blocks.filter { !placed.contains($0.id) && model.stands($0) }
  }

  private func hiddenWarnings(_ tabs: TabsBlock) -> [Block] {
    let open = model.openTab(tabs)
    let seen = Set(tabs.tabs.indices.contains(open) ? held(tabs.tabs[open].blocks) : [])
    return tabs.tabs.flatMap { held($0.blocks) }.filter { !seen.contains($0) }
      .compactMap { view.block($0) }.filter(model.stands).compactMap(\.warning)
  }

  /// These blocks and all that stands in them.
  private func held(_ ids: [BlockId]) -> [BlockId] {
    ids.flatMap { [$0] + held(view.block($0)?.inside ?? []) }
  }

  /// Exactly one: the one the bot named, else the first.
  var lead: Block? {
    let lead = view.block(view.lead).flatMap { model.stands($0) ? $0 : nil }
    return lead ?? own.first
  }

  /// How to start, where no part holds anything yet. Rows that a filter hides are there: only what was sent counts.
  var start: (how: String?, actions: [Action])? {
    var (isEmpty, how) = (false, [String]())
    for block in view.blocks {
      switch holds(block) {
      case .something: return nil
      case .nothing: isEmpty = true
      case .words(let words): how.append(words)
      case .noMatter: break
      }
    }
    guard isEmpty, how.count <= 1 else { return nil }
    return (how.first, foot.filter { $0.does.onDevice == nil })
  }

  private enum Holds {
    case something, nothing, noMatter
    case words(String)
  }

  private func holds(_ block: Block) -> Holds {
    let isEmpty: Bool
    switch block {
    case .list(let list): isEmpty = list.rows.isEmpty
    case .table(let table): isEmpty = table.rows.isEmpty
    case .timeline(let timeline): isEmpty = timeline.events.isEmpty
    case .chart(let chart): isEmpty = (chart.x ?? []).isEmpty && view.block(chart.rows).isEmptyList
    case .calendar(let calendar):
      isEmpty =
        (calendar.events ?? []).isEmpty && (calendar.marks ?? []).isEmpty
        && (calendar.values ?? []).isEmpty && view.block(calendar.rows).isEmptyList
      // The days of a week are a way to choose, not something that is there.
      if isEmpty, calendar.kind == .week { return .noMatter }
    case .media(let media): isEmpty = media.pictures.isEmpty
    case .text(let text): return text.kind == .warning ? .something : .words(text.text)
    case .stat(let stat):
      // A count of rows that are not there says nothing new.
      guard case .worked(let worked) = stat.value, let of = view.block(worked.of?.block),
        case .nothing = holds(of)
      else { return .something }
      return .noMatter
    case .columns, .section, .tabs, .strip: return .noMatter
    default: return isRange(block) ? .noMatter : .something
    }
    return isEmpty ? .nothing : .something
  }

  // MARK: Card

  struct Card {
    /// Above the head, from edge to edge.
    var picture: Block?
    var blocks: [Block] = []
    var foot: [Action] = []
    /// The knob of a slider is the last thing on it.
    var endsInKnob = false
  }

  var card: Card {
    var card = Card()
    card.blocks = Rules.cardBlocks(view, state: model.ruling).compactMap(view.block)
    if let first = card.blocks.first, Self.isPicture(first) {
      card.picture = first
      card.blocks.removeFirst()
    }
    // The strip of days is the way to the day under it.
    if let week = card.blocks.firstIndex(where: Self.isWeek),
      let first = card.blocks.first, case .calendar = first
    {
      card.blocks.insert(card.blocks.remove(at: week), at: 0)
    }
    card.foot = Self.few(foot)
    card.endsInKnob =
      card.foot.isEmpty && (view.fixed ?? []).isEmpty && model.changed == nil && model.said == nil
      && card.blocks.last.map(endsInKnob) == true
    return card
  }

  private func endsInKnob(_ block: Block) -> Bool {
    if case .slider = block { return true }
    guard case .columns(let columns) = block else { return false }
    return model.blocks(columns.blocks).contains { if case .slider = $0 { true } else { false } }
  }

  /// A card has room for one quiet act and one pill. The black one goes before the others.
  static func few(_ acts: [Action]) -> [Action] {
    let quiet = acts.filter { $0.role == .quiet }
    let pills = acts.filter { $0.role != .quiet }
    guard let pill = pills.first(where: { $0.role == .main }) ?? pills.first else {
      return Array(quiet.prefix(2))
    }
    return quiet.prefix(1) + [pill]
  }

  /// Pictures lead over the head of a card, from edge to edge.
  private static func isPicture(_ block: Block) -> Bool {
    switch block {
    case .media, .map: true
    default: false
    }
  }

  private static func isWeek(_ block: Block) -> Bool {
    if case .calendar(let calendar) = block { calendar.kind == .week } else { false }
  }

  private func hasControl(_ block: Block) -> Bool {
    Rules.isControl(block)
      || block.inside.contains { view.block($0).map(Rules.isControl) == true }
  }

  /// The choice of how far back a chart looks.
  private func isRange(_ block: Block) -> Bool {
    view.blocks.contains { other in
      if case .chart(let chart) = other { chart.range == block.id } else { false }
    }
  }

  // MARK: Foot

  /// The acts that no part of the view shows.
  var foot: [Action] {
    let placed = Set(view.blocks.flatMap(\.acts))
    let free = (view.actions ?? []).filter { !placed.contains($0.id) && !isOfQuiz($0) }
    // At most one black pill, whatever was sent.
    return free.map { action in
      guard action.role == .main, !model.isMain(action, row: nil) else { return action }
      var soft = action
      soft.role = .soft
      return soft
    }
  }

  /// A quiz goes on by its own pill, beside what is right so far.
  private func isOfQuiz(_ action: Action) -> Bool {
    guard let local = action.does.onDevice, local.op == .next || local.op == .reset,
      case .choice(let block) = local.block.flatMap(view.block)
    else { return false }
    return block.kind == .quiz
  }

  /// A page is open already.
  var pageFoot: [Action] { foot.filter { $0.does.onDevice?.op != .open } }

  // MARK: Two columns

  struct Columns {
    /// Over both columns, only in the panel.
    var wide: [Block] = []
    var first: [Block] = []
    var second: [Block] = []
    /// With nothing to look at, what is moved and what follows from it are worth the same width.
    var isEven = false
  }

  /// The lead and what is seen at a glance on the left; what is read and used on the right.
  var columns: Columns {
    let lead = lead
    let seen = top.contains { Self.isSeen($0) && $0 != lead } || lead.map(Self.isSeen) == true
    let own = Set(own.map(\.id))
    var columns = Columns()
    columns.isEven = !seen
    for (place, block) in top.enumerated() {
      let isFirst: Bool =
        if block == lead || !own.contains(block.id) {
          true
        } else if Self.isSeen(block) || holdsSeen(block) {
          true
        } else if isRange(block), place + 1 < top.count, Self.isSeen(top[place + 1]) {
          true
        } else if case .columns = block {
          if case .stat = lead { seen } else { false }
        } else {
          !seen && hasControl(block)
        }
      if isFirst { columns.first.append(block) } else { columns.second.append(block) }
    }
    return columns
  }

  /// A few words are not a column: with nothing to see and nothing to move, all stands in one.
  var fillsTwo: Bool {
    let columns = columns
    return !columns.second.isEmpty
      && columns.first.contains { Self.isSeen($0) || holdsSeen($0) || hasControl($0) }
  }

  /// Beside the talk: a picture or a table takes the whole width, then two narrow columns.
  var panel: Columns {
    var columns = Columns()
    let top = top
    if top.contains(where: { if case .table = $0 { true } else { false } }) {
      columns.wide = top
      return columns
    }
    // All down to the last picture, so that no picture is made narrow.
    let seen = top.lastIndex { Self.isSeen($0) || holdsSeen($0) || $0 == lead || isRange($0) }
    columns.wide = Array(top[...(seen ?? -1)])
    let rest = top[((seen ?? -1) + 1)...]
    guard !rest.contains(where: Self.needsWidth) else {
      columns.wide += rest
      return columns
    }
    columns.first = Array(rest.prefix(1))
    columns.second = Array(rest.dropFirst())
    if columns.second.isEmpty {
      columns.wide += columns.first
      columns.first = []
    }
    return columns
  }

  /// Rows with a line of their own between the name and the number, or with more words than half a panel holds.
  private static func needsWidth(_ block: Block) -> Bool {
    guard case .list(let list) = block else { return false }
    return list.rows.contains { $0.spark != nil || ($0.detail?.count ?? 0) > wordsInHalf }
  }

  /// How many letters stand under a name beside a number in the narrower column of a panel.
  static let wordsInHalf = 26

  private static func isSeen(_ block: Block) -> Bool {
    switch block {
    case .chart, .calendar, .media, .map, .drawing, .board, .tree: true
    default: false
    }
  }

  private func holdsSeen(_ block: Block) -> Bool {
    if case .columns = block { return false }
    return block.inside.contains { id in view.block(id).map(Self.isSeen) == true }
  }
}

extension Block? {
  /// Whether nothing is there to draw a chart or a calendar from.
  fileprivate var isEmptyList: Bool {
    switch self {
    case nil: true
    case .list(let list): list.rows.isEmpty
    case .table(let table): table.rows.isEmpty
    case .timeline(let timeline): timeline.events.isEmpty
    case .calendar(let calendar): (calendar.events ?? []).isEmpty
    default: false
    }
  }
}

extension Block {
  /// Only what it warns of, with no heading: a gap that was found, a thing that was not checked.
  fileprivate var warning: Block? {
    switch self {
    case .text(let text): return text.kind == .warning ? self : nil
    case .list(var list):
      list.rows = list.rows.filter { $0.keep == true || $0.state == .notChecked }
      (list.title, list.aside, list.action, list.more) = (nil, nil, nil, nil)
      return list.rows.isEmpty ? nil : .list(list)
    default: return nil
    }
  }
}
