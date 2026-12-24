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
        title: block.title, aside: block.aside?.amount(clock), action: model.action(block.action)
      ) {
        VStack(alignment: .leading, spacing: 0) {
          switch block.kind {
          case .month:
            if size.isAccessibilitySize { MonthRows(words: days) } else { Months(words: days) }
          case .day:
            if size.isAccessibilitySize || form == .card {
              DayRows(words: days)
            } else {
              DayHours(words: days)
            }
          case .week, .unknown:
            if size.isAccessibilitySize {
              Text(verbatim: clock.fullDay(days.chosen)).letters(.text)
                .foregroundStyle(Tint.text2).wraps()
            } else {
              Week(words: days) { model.choose(clock.key($0)) }
            }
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
    let rows = model.view.rows(of: .calendar(block), state: model.standing) ?? []
    guard let part = part(clock) else { return rows }
    return part.rows.compactMap { rows.indices.contains($0.index) ? rows[$0.index] : nil }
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
    let count = clock.calendar.dateComponents([.day], from: from, to: to).day ?? 0
    return (0...max(min(count, 366), 0)).compactMap {
      clock.calendar.date(byAdding: .day, value: $0, to: from)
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
    let end: Double
  }

  var events: [Event] {
    rows.compactMap { row in
      guard let at = row["at"]?.text.map(clock.stamp), let date = at.date, at.minute != nil,
        clock.calendar.isDate(date, inSameDayAs: chosen)
      else { return nil }
      let start = clock.hours(date)
      let until = row["until"]?.text.map(clock.stamp)
      let end: Double =
        if let date = until?.date, until?.minute != nil {
          clock.calendar.isDate(date, inSameDayAs: chosen) ? clock.hours(date) : 24
        } else {
          until?.minute.map { Double($0) / 60 } ?? start + 0.5
        }
      return Event(
        id: row["id"]?.text, title: row["title"]?.text ?? "", detail: row["detail"]?.text,
        isPick: row["pick"]?.flag == true, action: row["action"]?.text, start: start,
        end: max(end, start + 0.25))
    }.sorted { ($0.start, $0.end) < ($1.start, $1.end) }
  }

  var now: Double? {
    clock.calendar.isDate(chosen, inSameDayAs: clock.now) ? clock.hours(clock.now) : nil
  }

  /// "Room 2, until 12:30"
  func detail(_ event: Event) -> String? {
    if event.detail == nil, let now, event.start > now, event.start - now <= 1 {
      return KitWords.inMinutes(Int(((event.start - now) * 60).rounded()))
    }
    let until =
      event.end - event.start > 1
      ? KitWords.until(clock.time(Int((event.end * 60).rounded()))) : nil
    return [event.detail, until].compactMap(\.self).nonEmpty?.joined(separator: ", ").begun
  }

  func time(_ event: Event) -> String { clock.time(Int((event.start * 60).rounded())) }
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
    let rows = (before + count + 6) / 7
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
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: words.spoken(month)))
  }

  private var height: CGFloat {
    isSmall ? KitSize.cellSmall : form == .card ? KitSize.cellInCard : KitSize.cell
  }

  private func cell(_ day: Int, _ date: Date, _ level: Int) -> some View {
    let isLater = date > words.clock.today
    let isToday = date == words.clock.today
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
      [clock.day(day.date), day.value.map { Said.number($0) }].compactMap(\.self)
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
    row.end = value.map { Said.number($0) }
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

/// The hours of one day with its blocks, and a line where it is now.
private struct DayHours: View {
  let words: CalendarWords
  @Environment(\.kitBot) private var bot

  var body: some View {
    let events = words.events
    let from = min(KitSize.dayFrom, Int((events.first?.start ?? 24).rounded(.down)))
    let last = events.map(\.end).max() ?? 0
    let to = max(KitSize.dayTo, Int(last.rounded(.up)))
    let lanes = Self.lanes(events)
    ZStack(alignment: .topLeading) {
      ForEach(from...to, id: \.self) { hour in
        HourLine(words: words.clock.time(hour * 60)).offset(y: y(Double(hour), from))
      }
      ForEach(Array(events.enumerated()), id: \.offset) { place, event in
        let lane = lanes[place]
        let height = max(KitSize.blockLeast, CGFloat(event.end - event.start) * KitSize.hour - 3)
        DayBlock(event: event, detail: event.detail, height: height)
          .modifier(InLane(place: lane.place, of: lane.of))
          .offset(y: y(event.start, from) + KitSize.dayTop + KitSize.blockTop)
      }
      if let now = words.now, now >= Double(from), now <= Double(to) {
        NowLine().offset(y: y(now, from) + KitSize.dayTop - KitSize.now / 2)
      }
    }
    .frame(
      maxWidth: .infinity, minHeight: CGFloat(to - from) * KitSize.hour + KitSize.dayTop * 2,
      alignment: .topLeading
    )
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
    .accessibilityElement(children: .contain)
  }

  private func y(_ hour: Double, _ from: Int) -> CGFloat {
    CGFloat(hour - Double(from)) * KitSize.hour
  }

  /// Blocks at the same time stand beside each other.
  static func lanes(_ events: [CalendarWords.Event]) -> [(place: Int, of: Int)] {
    var lanes = events.map { _ in (place: 0, of: 1) }
    var group: [Int] = []
    var until = 0.0
    var ends: [Double] = []
    func close() {
      for index in group { lanes[index].of = max(ends.count, 1) }
      (group, ends) = ([], [])
    }
    for (index, event) in events.enumerated() {
      if event.start >= until { close() }
      if let free = ends.firstIndex(where: { $0 <= event.start }) {
        lanes[index].place = free
        ends[free] = event.end
      } else {
        lanes[index].place = ends.count
        ends.append(event.end)
      }
      group.append(index)
      until = max(until, event.end)
    }
    close()
    return lanes
  }
}

private struct InLane: ViewModifier {
  let place: Int
  let of: Int

  func body(content: Content) -> some View {
    HStack(spacing: Space.xs) {
      ForEach(0..<of, id: \.self) { lane in
        if lane == place { content } else { Color.clear.frame(height: 1) }
      }
    }
    .padding(.leading, KitSize.block)
  }
}

private struct HourLine: View {
  let words: String

  var body: some View {
    HStack(spacing: Space.s) {
      Text(verbatim: words).letters(.axis).foregroundStyle(Tint.text2).lineLimit(1).fixedSize()
        .frame(minWidth: KitSize.hourLabel, alignment: .trailing)
      Rectangle().fill(Tint.hairline).frame(height: Size.line)
    }
    .frame(height: KitSize.dayTop * 2)
    .accessibilityHidden(true)
  }
}

private struct DayBlock: View {
  let event: CalendarWords.Event
  let detail: String?
  let height: CGFloat
  @Environment(\.kitBot) private var bot

  var body: some View {
    let isLead = event.isPick
    let tint = BotTint(bot.colour)
    HStack(alignment: .firstTextBaseline, spacing: Space.tight) {
      Text(verbatim: event.title).letters(.block).foregroundStyle(Tint.ink).lineLimit(1)
        .layoutPriority(1)
      if let detail {
        Text(verbatim: detail).letters(.small).foregroundStyle(Tint.text2).lineLimit(1)
      }
    }
    .padding(.horizontal, Space.m)
    .padding(.vertical, height < KitSize.blockSmall ? Space.xs : Space.tight)
    .frame(maxWidth: .infinity, minHeight: height, maxHeight: height, alignment: .topLeading)
    .background(alignment: .leading) {
      ZStack(alignment: .leading) {
        isLead ? tint.lead : BotTint.block
        if isLead { LeadEdge(corner: corner).fill(tint.full, style: FillStyle(eoFill: true)) }
      }
    }
    .clipShape(.kit(corner))
    .accessibilityElement(children: .combine)
  }

  private var corner: CGFloat {
    height < KitSize.blockSmall ? KitCorner.blockSmall : KitCorner.block
  }
}

/// The coloured edge of the block that matters: it runs out into the two corners.
private struct LeadEdge: Shape {
  let corner: CGFloat

  func path(in rect: CGRect) -> Path {
    var path = Path(rect)
    let inner = CGRect(
      x: rect.minX + KitSize.blockLead, y: rect.minY, width: rect.width, height: rect.height)
    path.addPath(UnevenRoundedRectangle.kit(leading: corner).path(in: inner))
    return path
  }
}

private struct NowLine: View {
  var body: some View {
    Rectangle().fill(Tint.ink).frame(height: KitSize.now)
      .overlay(alignment: .leading) {
        Circle().fill(Tint.ink).frame(width: KitSize.nowDot, height: KitSize.nowDot)
          .offset(x: -KitSize.nowDot / 2)
      }
      .padding(.leading, KitSize.hourLine)
      .accessibilityHidden(true)
  }
}
