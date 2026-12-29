import Look
import SwiftUI
import XinuProtocol

/// Days: a strip of them, a month as a grid, or one day with its hours.
struct CalendarView: View {
  let block: CalendarBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    WithClock { clock in
      let days = CalendarWords(block, rows: rows(clock), clock)
      KitGroup(
        title: block.title, aside: block.aside?.amount(clock, in: model.view),
        action: model.action(block.action)
      ) {
        VStack(alignment: .leading, spacing: 0) {
          switch block.kind {
          case .month:
            if size.isAccessibilitySize { MonthRows(words: days) } else { Months(words: days) }
          case .day:
            ForEach(Array(days.allDay.enumerated()), id: \.offset) { RowView(row: $1) }
            if size.isAccessibilitySize || form == .card {
              if days.events.isEmpty, days.allDay.isEmpty, more(clock) == nil {
                NothingLine(KitWords.nothingThatDay)
              }
              DayRows(words: days)
            } else {
              DayHours(words: days, free: free(clock, days.chosen))
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
            }
          case .week, .unknown:
            if size.isAccessibilitySize {
              Text(verbatim: clock.fullDay(days.chosen)).letters(.text)
                .foregroundStyle(Tint.text2).wraps()
            } else {
              Week(words: days) { model.choose(clock.key($0)) }
            }
          }
          if let matters = matters(clock) {
            Text(verbatim: matters).letters(.small).fontWeight(.semibold)
              .foregroundStyle(Tint.ink).wraps().padding(.top, Space.xs)
              .padding(.leading, size.isAccessibilitySize ? 0 : KitSize.rowTime + KitSpace.row)
          }
          if let more = more(clock) {
            MoreLine(words: more, indent: block.kind == .day ? KitSize.rowTime + KitSpace.row : 0)
          }
        }
      }
    }
  }

  /// What the days hold, wherever its rows stand. A card shows the next three of a day.
  private func rows(_ clock: Clock) -> [KitRow] {
    let rows = model.view.rows(of: .calendar(block), state: model.ruling) ?? []
    guard let part = part(clock) else { return rows }
    return part.rows.compactMap { rows.indices.contains($0.index) ? rows[$0.index] : nil }
  }

  /// "Dentist: leave by 15:05": what the bot marked in the day is said, also where a card does not come to its row.
  private func matters(_ clock: Clock) -> String? {
    guard let part = part(clock) else { return nil }
    let shown = Set(part.rows.map(\.index))
    let rows = (model.view.rows(of: .calendar(block), state: model.ruling) ?? []).enumerated()
    let hidden = rows.filter { !shown.contains($0.offset) && $0.element["pick"]?.flag == true }
    let words = CalendarWords(block, rows: hidden.map(\.element), clock)
    let next = words.events.first { $0.detail != nil && !words.isOver($0) }
    return next.flatMap { event in event.detail.map { "\(event.title): \($0)" } }
  }

  /// From when on the view says that this day is free.
  private func free(_ clock: Clock, _ day: Date) -> Double? {
    model.view.blocks.lazy.compactMap { other -> Double? in
      guard case .stat(let stat) = other, case .worked(let worked) = stat.value,
        worked.rule == .freeFrom, worked.of?.block == block.id, case .text(let text) = worked.result
      else { return nil }
      let stamp = clock.stamp(text)
      guard let date = stamp.date, stamp.minute != nil,
        clock.calendar.isDate(date, inSameDayAs: day)
      else { return nil }
      return clock.hours(stamp)
    }.first
  }

  private func more(_ clock: Clock) -> String? { part(clock)?.more ?? block.more }

  private func part(_ clock: Clock) -> KitPart? {
    guard block.kind == .day, form == .card else { return nil }
    return model.parts(of: .calendar(block), in: form, clock).first
  }
}

/// The days of a calendar block and what lies on each.
struct CalendarWords {
  let block: CalendarBlock
  let clock: Clock
  let from: Date
  let to: Date
  let chosen: Date
  private let rows: [KitRow]

  init(_ block: CalendarBlock, rows: [KitRow] = [], _ clock: Clock) {
    self.block = block
    self.rows = rows
    self.clock = clock
    let day = { (text: String?) in text.flatMap { clock.stamp($0).date } }
    let calendar = clock.calendar
    let first = day(block.from)
    let last = day(block.to)
    let isIn = { (date: Date) in
      first.map { $0 <= date } != false && last.map { $0 >= date } != false
    }
    let standing =
      day(block.day) ?? (isIn(clock.today) ? clock.today : first ?? clock.today)
    self.chosen = standing
    let span = calendar.dateInterval(
      of: block.kind == .month ? .month : .weekOfYear, for: last ?? standing)
    from = first ?? span?.start ?? standing
    to =
      last ?? span.flatMap { calendar.date(byAdding: .day, value: -1, to: $0.end) } ?? standing
  }

  func days(_ from: Date, _ to: Date) -> [Date] {
    (0...max(min(clock.days(from: from, to: to), 366), 0)).compactMap {
      clock.calendar.date(byAdding: .day, value: $0, to: from).map(clock.calendar.startOfDay)
    }
  }

  func key(_ date: Date) -> String { clock.key(date) }

  var marked: Set<String> { Set(block.marks ?? []) }

  var values: [String: Double] {
    Dictionary((block.values ?? []).map { ($0.day, $0.value) }) { max($0, $1) }
  }

  /// From 1 to 4, and 0 where nothing was. The strongest value has the strongest tint.
  func level(_ day: String, _ value: Double?) -> Int {
    guard value != nil || marked.contains(day) else { return 0 }
    return Rules.tint(value, max: block.max ?? values.values.max() ?? 0)
  }

  /// The months of the block, the last one last.
  var months: [Date] {
    var months: [Date] = []
    var month = clock.calendar.dateInterval(of: .month, for: from)?.start
    while let next = month, next <= to, months.count < 12 {
      months.append(next)
      month = clock.calendar.date(byAdding: .month, value: 1, to: next)
    }
    return months
  }

  // MARK: One day

  struct Event {
    let id: RowId?
    let title: String
    let detail: String?
    let isPick: Bool
    let action: ViewActionId?
    let start: Double
    /// Where it began, if nothing says when it ends.
    let end: Double
    let hasEnd: Bool
    /// The moments of both. On the day that the clocks change, the hours between them are not the time between them.
    var begins: Date?
    var ends: Date?
  }

  var events: [Event] {
    rows.compactMap { row in
      guard let at = row["at"]?.text.map(clock.stamp), let minute = at.minute,
        at.date.map({ clock.calendar.isDate($0, inSameDayAs: chosen) }) ?? true
      else { return nil }
      // A time with no date is one of the day that is shown.
      let start = clock.hours(at) ?? 0
      let until = row["until"]?.text.map(clock.stamp)
      let end: Double =
        if let date = until?.date, until?.minute != nil {
          clock.calendar.isDate(date, inSameDayAs: chosen)
            ? until.flatMap(clock.hours) ?? start : 24
        } else {
          until?.minute.map { Double($0) / 60 } ?? start
        }
      let begins = at.date ?? clock.moment(minute)
      let ends = until?.minute.flatMap { until?.date ?? clock.moment($0) }
      return Event(
        id: row["id"]?.text, title: row["title"]?.text ?? "", detail: row["detail"]?.text,
        isPick: row["pick"]?.flag == true, action: row["action"]?.text, start: start,
        end: max(end, start), hasEnd: until?.minute != nil, begins: begins, ends: ends ?? begins)
    }.sorted { ($0.start, $0.end) < ($1.start, $1.end) }
  }

  /// What stands on the day and says no time.
  var allDay: [ListRowWords] {
    rows.compactMap { row in
      guard let text = row["at"]?.text else { return nil }
      let at = clock.stamp(text)
      guard at.minute == nil,
        at.date.map({ clock.calendar.isDate($0, inSameDayAs: chosen) }) ?? true
      else { return nil }
      var words = ListRowWords(title: row["title"]?.text ?? "")
      words.id = row["id"]?.text
      words.detail = [KitWords.allDay, row["detail"]?.text].compactMap(\.self).joined(
        separator: ", ")
      words.action = row["action"]?.text
      return words
    }
  }

  var now: Double? {
    clock.calendar.isDate(chosen, inSameDayAs: clock.now) ? clock.hours(clock.now) : nil
  }

  /// Only today something can be over.
  func isOver(_ event: Event) -> Bool {
    guard now != nil, let ends = event.ends else { return false }
    return ends <= clock.now
  }

  /// "Room 2, until 12:30"
  func detail(_ event: Event) -> String? {
    if event.detail == nil, now != nil, let left = event.begins?.timeIntervalSince(clock.now),
      left > 0, left <= 60 * 60
    {
      return KitWords.inMinutes(max(1, Rules.whole((left / 60).rounded())))
    }
    let until = event.end - event.start > 1 ? until(event) : nil
    return [event.detail, until].compactMap(\.self).nonEmpty?.joined(separator: ", ").begun
  }

  func until(_ event: Event) -> String {
    KitWords.until(clock.time(Rules.whole((event.end * 60).rounded())))
  }

  func time(_ event: Event) -> String { clock.time(Rules.whole((event.start * 60).rounded())) }
}

// MARK: Week

private struct Week: View {
  let words: CalendarWords
  let choose: (Date) -> Void

  var body: some View {
    let days = words.days(words.from, words.to)
    if days.count <= KitSize.daysInRow {
      HStack(spacing: 0) { each(days) }
    } else {
      StripScroll { each(days).frame(width: KitSize.day) }
    }
  }

  private func each(_ days: [Date]) -> some View {
    let marked = words.marked
    return ForEach(days, id: \.self) { date in
      let isOn = words.clock.calendar.isDate(date, inSameDayAs: words.chosen)
      let isToday = words.clock.calendar.isDate(date, inSameDayAs: words.clock.now)
      let isMarked = marked.contains(words.key(date))
      Button {
        choose(date)
      } label: {
        VStack(spacing: 0) {
          Text(verbatim: words.clock.letter(date)).letters(.dayName).foregroundStyle(Tint.text2)
          Text(verbatim: "\(words.clock.calendar.component(.day, from: date))").letters(.dayNumber)
            .foregroundStyle(isOn ? Tint.onInk : Tint.ink)
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .frame(maxWidth: KitSize.dayDisc, maxHeight: KitSize.dayDisc)
            .aspectRatio(1, contentMode: .fit)
            .background(isOn ? Tint.ink : isToday ? Tint.fill : .clear, in: .circle)
            .padding(.top, Space.hair)
          Circle().fill(isMarked ? AnyShapeStyle(KitTone.full) : AnyShapeStyle(.clear))
            .frame(width: KitSize.dayDot, height: KitSize.dayDot).padding(.top, KitSpace.cellsSmall)
        }
        .frame(maxWidth: .infinity).contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      .accessibilityLabel(Text(verbatim: words.clock.fullDay(date)))
      .accessibilityValue(Text(verbatim: isMarked ? KitWords.hasEntries : ""))
      .accessibilityAddTraits(isOn ? .isSelected : [])
    }
  }
}

// MARK: Month

/// One month on the phone and in a card, up to three side by side on a page of the Mac.
private struct Months: View {
  let words: CalendarWords
  @Environment(\.kitForm) private var form
  @Environment(\.kitIsPicture) private var isPicture

  var body: some View {
    let months = words.months
    if months.count > 1, Size.target == Size.pointer, form == .page {
      Grid(horizontalSpacing: KitSpace.months, verticalSpacing: KitSpace.months) {
        ForEach(Array(stride(from: 0, to: months.count, by: 3)), id: \.self) { first in
          GridRow(alignment: .top) {
            ForEach(months[first..<min(first + 3, months.count)], id: \.self) { month in
              VStack(alignment: .leading, spacing: Space.tight) {
                Text(verbatim: words.clock.month(month)).letters(.more).foregroundStyle(Tint.ink)
                MonthGrid(words: words, month: month, isSmall: true)
              }
            }
          }
        }
      }
    } else if months.count > 1, !isPicture, form != .card {
      ScrollView(.horizontal) {
        LazyHStack(alignment: .top, spacing: KitSpace.months) {
          ForEach(months, id: \.self) { month in
            MonthGrid(words: words, month: month, isSmall: false).containerRelativeFrame(
              .horizontal)
          }
        }
        .scrollTargetLayout()
      }
      .scrollIndicators(.hidden).scrollTargetBehavior(.viewAligned)
      .defaultScrollAnchor(.trailing).scrollClipDisabled()
    } else if let month = months.last {
      MonthGrid(words: words, month: month, isSmall: false)
    }
  }
}

private struct MonthGrid: View {
  let words: CalendarWords
  let month: Date
  let isSmall: Bool
  @Environment(\.kitForm) private var form
  @Environment(\.kitBot) private var bot

  var body: some View {
    let calendar = words.clock.calendar
    let count = calendar.range(of: .day, in: .month, for: month)?.count ?? 30
    let before = (calendar.component(.weekday, from: month) - calendar.firstWeekday + 7) % 7
    let rows = shownRows(before, count)
    let gap = isSmall ? KitSpace.cellsSmall : KitSpace.cells
    let values = words.values
    VStack(spacing: gap) {
      HStack(spacing: gap) {
        ForEach(0..<7, id: \.self) { day in
          Text(verbatim: words.clock.letter(column: day)).letters(.dayName)
            .foregroundStyle(Tint.text2).frame(maxWidth: .infinity)
        }
      }
      ForEach(0..<rows, id: \.self) { row in
        HStack(spacing: gap) {
          ForEach(0..<7, id: \.self) { column in
            let day = row * 7 + column - before + 1
            if day >= 1, day <= count,
              let date = calendar.date(byAdding: .day, value: day - 1, to: month)
            {
              cell(day, date, words.level(words.key(date), values[words.key(date)]))
            } else {
              Color.clear.frame(maxWidth: .infinity).frame(height: height)
            }
          }
        }
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
    .accessibilityLabel(Text(verbatim: words.spoken(month)))
  }

  /// A card ends with this week, where nothing is marked in the days after it.
  private func shownRows(_ before: Int, _ count: Int) -> Int {
    let all = (before + count + 6) / 7
    let clock = words.clock
    guard form == .card,
      clock.calendar.isDate(clock.today, equalTo: month, toGranularity: .month)
    else { return all }
    let now = (before + clock.calendar.component(.day, from: clock.today) + 6) / 7
    let last = clock.calendar.date(byAdding: .day, value: now * 7 - before, to: month) ?? month
    return words.held.contains { $0.date >= last } ? all : now
  }

  private var height: CGFloat {
    isSmall ? KitSize.cellSmall : form == .card ? KitSize.cellInCard : KitSize.cell
  }

  private func cell(_ day: Int, _ date: Date, _ level: Int) -> some View {
    let calendar = words.clock.calendar
    let isToday = calendar.isDate(date, inSameDayAs: words.clock.now)
    let isLater = !isToday && date > words.clock.today
    let shape = RoundedRectangle.kit(isSmall ? KitCorner.cellSmall : KitCorner.cell)
    return Text(verbatim: isSmall ? "" : "\(day)").letters(isToday ? .cellToday : .cell)
      .foregroundStyle(isLater && level == 0 ? Tint.faint : Tint.ink)
      .frame(maxWidth: .infinity).frame(height: height)
      .background(
        level > 0
          ? BotTint(bot.colour).level(level) : isLater ? .clear : Tint.fillSoft, in: shape
      )
      .overlay {
        if isToday {
          shape.inset(by: -KitSize.todayGap).stroke(Tint.ink, lineWidth: KitSize.today)
        }
      }
  }
}

extension CalendarWords {
  /// The days that hold something, the last one first.
  var held: [(date: Date, value: Double?)] {
    let values = values
    return Set(values.filter { $0.value > 0 }.map(\.key)).union(marked).sorted(by: >)
      .compactMap { key in clock.stamp(key).date.map { ($0, values[key]) } }
  }

  /// "March. A day with a headache. 11 March. 9 March"
  func spoken(_ month: Date) -> String {
    let days = held.filter {
      clock.calendar.isDate($0.date, equalTo: month, toGranularity: .month)
    }.map { day in
      [clock.day(day.date), day.value.map { clock.number($0) }].compactMap(\.self)
        .joined(separator: ", ")
    }
    return ([clock.month(month), block.means].compactMap(\.self) + days).joined(separator: ". ")
  }
}

/// A month at the largest text: only the days that hold something, in words.
private struct MonthRows: View {
  let words: CalendarWords

  var body: some View {
    ForEach(Array(words.held.enumerated()), id: \.offset) { _, day in
      RowView(row: row(day.date, day.value))
    }
  }

  private func row(_ date: Date, _ value: Double?) -> ListRowWords {
    var row = ListRowWords(title: words.clock.fullDay(date))
    row.end = value.map { words.clock.number($0) }
    return row
  }
}

// MARK: Day

/// What is still to come, as rows: for a card and for the largest text.
private struct DayRows: View {
  let words: CalendarWords

  var body: some View {
    ForEach(Array(words.events.enumerated()), id: \.offset) { RowView(row: row($1)) }
  }

  private func row(_ event: CalendarWords.Event) -> ListRowWords {
    var row = ListRowWords(title: event.title, lead: .time(words.time(event)))
    row.id = event.id
    row.detail = words.detail(event)
    row.action = event.action
    return row
  }
}
