import Look
import SwiftUI
import XinuProtocol

/// What happens in order, on a rail. The bot's own face stands where things are now.
struct TimelineRail: View {
  let block: TimelineBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form

  var body: some View {
    WithClock { clock in
      let part = model.parts(of: .timeline(block), in: form, clock).first
      let events = EventWords.all(
        part?.rows.map { block.events[$0.index] } ?? [], current: block.current, clock)
      KitGroup(
        title: block.title, aside: block.aside?.amount(clock, in: model.view),
        action: model.action(block.action)
      ) {
        VStack(alignment: .leading, spacing: 0) {
          if events.isEmpty { NothingLine(hasRows: false) }
          ForEach(Array(events.enumerated()), id: \.offset) { place, event in
            let isLast = place == events.count - 1
            EventRow(event: event, isLast: isLast && event.leg == nil)
            if let leg = event.leg { LegRow(words: leg, isLast: isLast) }
          }
          if let more = part?.more ?? block.more {
            MoreLine(words: more, indent: KitSize.eventTime + KitSize.eventMark + KitSpace.row * 2)
          }
        }
      }
    }
  }
}

extension TimelineBlock {
  /// Once something is done and nothing is said to happen now, the bot stands at what comes next.
  var current: TimelineEvent? {
    let states = events.map { $0.state ?? .next }
    guard states.contains(.done), !states.contains(.now), !states.contains(.need) else {
      return nil
    }
    return events.first { ($0.state ?? .next) == .next }
  }
}

struct EventWords {
  let id: RowId?
  let time: String?
  /// Said over the time where the day is another one.
  let day: String?
  let title: String
  let detail: String?
  let state: RowState
  let leg: String?
  let tag: String?
  let action: ViewActionId?

  static func all(_ events: [TimelineEvent], current: TimelineEvent?, _ clock: Clock)
    -> [EventWords]
  {
    var before: Date?
    return events.map { event in
      let at = event.at.map(clock.stamp)
      let date = (event.day.map(clock.stamp)?.date ?? at?.date).map(clock.calendar.startOfDay)
      let isNew = date != nil && date != before && (before != nil || date != clock.today)
      before = date ?? before
      return EventWords(
        id: event.id, time: at.flatMap { $0.isDay ? nil : clock.short($0) },
        day: isNew ? date.map(clock.dayWord) : nil, title: event.title,
        detail: detail(event, from: date, clock),
        state: event == current ? .now : event.state ?? .next, leg: event.leg, tag: event.tag,
        action: event.action)
    }
  }

  /// "Until 16:20 · Seat 4C", with its day where that is another one.
  private static func detail(_ event: TimelineEvent, from date: Date?, _ clock: Clock) -> String? {
    guard let until = event.until.map(clock.stamp) else { return event.detail }
    let isSameDay = until.date.map(clock.calendar.startOfDay) == date
    let words = KitWords.until(isSameDay ? clock.short(until) : clock.long(until)).begun
    return [words, event.detail].compactMap(\.self).joined(separator: " · ")
  }

  var spoken: String {
    [saidState, day, time, title, tag, detail].compactMap(\.self)
      .joined(separator: ". ")
  }

  /// A state that this version does not know is not said as "Next". The tag says what there is to say.
  private var saidState: String? {
    if case .unknown = state { nil } else { KitWords.state(state) }
  }
}

private struct EventRow: View {
  let event: EventWords
  let isLast: Bool
  @Environment(KitModel.self) private var model
  @Environment(\.kitBot) private var bot
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let isDone = event.state == .done
    HStack(alignment: .top, spacing: KitSpace.row) {
      if !size.isAccessibilitySize { EventTime(event: event) }
      VStack(spacing: 0) {
        EventMark(state: event.state)
        if !isLast {
          Capsule().fill(isDone ? BotTint(bot.colour).done : Tint.hairline)
            .frame(width: KitSize.rail).frame(maxHeight: .infinity)
        }
      }
      VStack(alignment: .leading, spacing: 0) {
        if size.isAccessibilitySize, let time = [event.day, event.time].compactMap(\.self).nonEmpty
        {
          Text(verbatim: time.joined(separator: ", ")).letters(.small).foregroundStyle(Tint.text2)
        }
        Sides(gap: KitSpace.tag) {
          Text(verbatim: event.title).letters(isDone ? .eventDone : .event)
            .foregroundStyle(isDone ? Tint.text2 : Tint.ink).wraps()
        } note: {
          if let tag = event.tag { Tag(tag) }
        }
        if let detail = event.detail {
          Text(verbatim: detail).letters(.small).foregroundStyle(Tint.text2).wraps()
        }
        if let action = model.action(event.action) {
          KitPill(action: action, row: event.id, size: .small).padding(.top, Space.s)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.bottom, isLast ? 0 : KitSpace.event)
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: event.action == nil ? .ignore : .contain)
    .accessibilityAddTraits(event.action == nil ? .words : [])
    .accessibilityLabel(Text(verbatim: event.spoken))
  }
}

private struct EventTime: View {
  let event: EventWords
  @ScaledMetric(relativeTo: .footnote) private var letter: CGFloat = 1

  var body: some View {
    AtMost(width: KitSize.timeMost * max(letter, 1)) {
      VStack(alignment: .trailing, spacing: 0) {
        if let day = event.day { Text(verbatim: day) }
        if let time = event.time { Text(verbatim: time) }
      }
      .multilineTextAlignment(.trailing)
    }
    .letters(.eventTime).foregroundStyle(Tint.text2)
    .frame(minWidth: KitSize.eventTime * max(letter, 1), alignment: .trailing)
    .padding(.top, KitSpace.eventTime)
  }
}

struct EventMark: View {
  let state: RowState
  @Environment(\.kitBot) private var bot
  @Environment(\.kitForm) private var form

  var body: some View {
    let tint = BotTint(bot.colour)
    ZStack {
      switch state {
      case .done:
        Circle().fill(tint.done).frame(width: KitSize.eventDone, height: KitSize.eventDone)
        Image(systemName: "checkmark").font(KitSymbol.checkSmall).foregroundStyle(tint.onDone)
      case .now: AtWork(size: KitSize.eventMark)
      case .problem, .notChecked:
        Image(systemName: "exclamationmark.triangle").font(KitSymbol.warning)
          .foregroundStyle(Tint.danger)
      case .need:
        Circle().fill(Tint.ink)
        Image(systemName: "person").font(KitSymbol.small).foregroundStyle(Tint.onInk)
      case .next, .unknown:
        Circle().strokeBorder(Tint.faint, lineWidth: KitSize.ring)
          .frame(width: KitSize.hollow, height: KitSize.hollow)
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .frame(width: KitSize.eventMark, height: KitSize.eventMark)
  }
}

/// How one gets to the next: a dotted rail with one small line.
private struct LegRow: View {
  let words: String
  let isLast: Bool
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .footnote) private var letter: CGFloat = 1

  var body: some View {
    HStack(alignment: .top, spacing: KitSpace.row) {
      if !size.isAccessibilitySize {
        Color.clear.frame(width: KitSize.eventTime * max(letter, 1), height: 1)
      }
      Upright().stroke(
        Tint.faint,
        style: StrokeStyle(lineWidth: KitSize.rail, lineCap: .round, dash: KitSize.railDash)
      )
      .frame(width: KitSize.eventMark).frame(maxHeight: .infinity)
      Text(verbatim: words).letters(.leg).foregroundStyle(Tint.text2).wraps()
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, isLast ? 0 : KitSpace.leg)
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

struct Upright: Shape {
  func path(in rect: CGRect) -> Path {
    Path { path in
      path.move(to: CGPoint(x: rect.midX, y: rect.minY))
      path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
    }
  }
}

extension Array {
  var nonEmpty: Self? { isEmpty ? nil : self }
}
