import XinuProtocol

/// What a view says at a glance, where there is room for one thing: its lead in a few words, and one line under it.
@MainActor
struct LeadWords {
  let lead: String
  var line: String?

  private init(_ lead: String, _ line: String? = nil) {
    (self.lead, self.line) = (lead, line)
  }

  /// Nil while nothing of the view is there.
  init?(_ model: KitModel, _ clock: Clock) {
    if case .waiting = model.freshness { return nil }
    guard var words = Self.current(model, clock) else {
      guard case .old = model.freshness else { return nil }
      self.init(KitWords.notUpdated)
      return
    }
    // Keep the last value and say that it is old in the one line under it.
    if case .old = model.freshness { words.line = KitWords.notUpdated }
    self = words
  }

  private static func current(_ model: KitModel, _ clock: Clock) -> LeadWords? {
    let compose = Compose(model)
    if let start = compose.start {
      return LeadWords(KitWords.nothingYet, start.how)
    }
    // A lead without words of its own, such as a picture, gives way to the next part that has some.
    for block in [compose.lead].compactMap(\.self) + compose.card.blocks {
      if let words = Self.words(block, model, clock) { return words }
    }
    return nil
  }

  private static func words(_ block: Block, _ model: KitModel, _ clock: Clock) -> LeadWords? {
    switch block {
    case .stat(let stat):
      let said = StatWords(stat, clock, in: model.view)
      let change = said.change.map { KitWords.change($0.words, isDown: $0.isDown) }
      return LeadWords(said.sum, change ?? said.note ?? said.label)
    case .list(let list): return row(list, model, clock)
    case .table(let table): return row(table, model, clock)
    case .timeline(let timeline): return event(timeline, clock)
    case .calendar(let calendar): return event(calendar, clock)
    case .chart(let chart):
      let said = ChartWords(chart, clock)
      guard let line = said.main, let last = line.values.lastIndex(where: { $0 != nil }),
        let value = line.values[last]
      else { return nil }
      return LeadWords(said.said(value), said.title(last))
    case .text(let text): return LeadWords(text.strong ?? text.text)
    case .choice(let choice): return choice.label.map { LeadWords($0) }
    case .columns(let columns):
      return columns.blocks.compactMap { model.view.block($0) }
        .compactMap { words($0, model, clock) }.first
    default: return block.asList.flatMap { row($0, model, clock) }
    }
  }

  /// The first that is still to do, else the first.
  private static func row(_ list: ListBlock, _ model: KitModel, _ clock: Clock) -> LeadWords? {
    let rows = model.parts(of: .list(list), in: .card, clock).flatMap(\.rows)
      .filter { list.rows[$0.index].isTotal != true }
    let isOpen = { (row: KitPart.Row) in
      list.rows[row.index].done != true && list.rows[row.index].state != .done
    }
    guard let row = rows.first(where: isOpen) ?? rows.first else { return nil }
    let said = ListRowWords(
      list.rows[row.index], in: list, number: row.number, clock, view: model.view)
    let end = [said.end, said.endNote].compactMap(\.self).nonEmpty?.joined(separator: " ")
    let time: String? = if case .time(let time) = said.lead, !time.isEmpty { time } else { nil }
    return LeadWords(said.title, time ?? end ?? said.detail)
  }

  private static func row(_ table: TableBlock, _ model: KitModel, _ clock: Clock) -> LeadWords? {
    let words = TableWords(
      table, clock, model.parts(of: .table(table), in: .card, clock), readAt: model.view.asOf)
    let rows = words.groups.flatMap { $0.rows.map { $0.row } }.filter { $0.isTotal != true }
    guard let row = rows.first(where: words.isPick) ?? rows.first else { return nil }
    let said = words.row(row, number: nil, isNarrow: true)
    let end = [said.end, said.endNote].compactMap(\.self).nonEmpty?.joined(separator: " ")
    return LeadWords(said.title, end ?? said.detail)
  }

  /// Where things are now, else what comes next.
  private static func event(_ block: TimelineBlock, _ clock: Clock) -> LeadWords? {
    let events = EventWords.all(block.events, current: block.current, clock)
    let coming = block.events.firstIndex { event in
      event.state != .done && event.at.map(clock.stamp)?.date.map { $0 >= clock.now } == true
    }
    let now = events.firstIndex { $0.state == .now || $0.state == .need }
    guard let place = now ?? coming ?? events.firstIndex(where: { $0.state != .done }) else {
      return events.last.map { LeadWords($0.title, KitWords.state(.done)) }
    }
    let at = block.events[place].at.map(clock.stamp)
    return LeadWords(events[place].title, at.map { moment($0, clock) } ?? events[place].detail)
  }

  private static func event(_ block: CalendarBlock, _ clock: Clock) -> LeadWords? {
    let events = (block.events ?? []).map { (event: $0, at: clock.stamp($0.at)) }
    guard let next = events.first(where: { $0.at.date.map { $0 >= clock.now } == true }) else {
      return nil
    }
    return LeadWords(next.event.title, moment(next.at, clock))
  }

  /// "14:30" today, "Tomorrow 14:30", "Fri 5 Mar 14:30".
  private static func moment(_ stamp: Stamp, _ clock: Clock) -> String {
    guard let date = stamp.date, stamp.minute != nil,
      !clock.calendar.isDate(date, inSameDayAs: clock.now)
    else { return clock.near(stamp) }
    return "\(clock.near(stamp)) \(clock.time(date))"
  }
}
