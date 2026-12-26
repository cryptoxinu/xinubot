import Look
import SwiftUI

/// Where the blocks of a day stand, and how tall an hour is.
struct DayPlan: Equatable {
  struct Place: Equatable {
    var lane = 0
    var of = 1
    /// From the first hour down.
    let top: CGFloat
    let height: CGFloat
    /// Taller than its time, so it says when it ends.
    let isGrown: Bool
    /// As short as its time, with smaller letters.
    let isTight: Bool
  }

  let from: Int
  let to: Int
  let hour: CGFloat
  let places: [Place]

  /// An event is as long as it lasts. One that is too short for its words grows into the free time below it, up to the
  /// next one and never past the hour from which the view says that the day is free. Where that is too little the whole
  /// day is drawn taller. `letter` is how much larger than usual the letters are.
  init(_ events: [CalendarWords.Event], free: Double?, letter: CGFloat = 1) {
    let from = min(KitSize.dayFrom, Rules.whole((events.first?.start ?? 24).rounded(.down)))
    let to = max(KitSize.dayTo, Rules.whole((events.map(\.end).max() ?? 0).rounded(.up)))
    let rooms: [CGFloat] = events.map { event in
      var ends: [Double] = events.map(\.start).filter { $0 >= event.end && $0 > event.start }
      ends.append(Double(to))
      if let free, event.hasEnd, free >= event.end { ends.append(free) }
      return CGFloat((ends.min() ?? event.end) - event.start)
    }
    let gap = KitSize.blockGap
    let tight: CGFloat = KitSize.blockTight * letter
    let wanted: [CGFloat] = rooms.filter { $0 > 0 }.map { (tight + gap) / $0 }
    let hour = min(max(KitSize.hour, wanted.max() ?? 0), KitSize.hourMost)
    let least = KitSize.blockLeast * letter
    let heights: [CGFloat] = zip(events, rooms).map { event, room in
      let own: CGFloat = CGFloat(event.end - event.start) * hour - gap
      let grown: CGFloat = min(least, room * hour - gap)
      return max(own, grown, tight)
    }
    // Two blocks may touch, so a line of the lower edge does not count.
    let lanes = Self.lanes(
      events.map(\.start),
      until: zip(events, heights).map { event, height in
        max(event.end, event.start + Double((height - Size.line) / hour))
      })
    (self.from, self.to, self.hour) = (from, to, hour)
    places = events.indices.map { index in
      let (event, height) = (events[index], heights[index])
      let own = CGFloat(event.end - event.start) * hour - gap
      return Place(
        lane: lanes[index].place, of: lanes[index].of,
        top: CGFloat(event.start - Double(from)) * hour, height: height,
        isGrown: event.hasEnd && height > own + gap, isTight: height < least - Size.line)
    }
  }

  /// Blocks that would cover each other stand beside each other. What counts is where a block ends as it is drawn: an
  /// event without an end takes no time, but its words take room.
  private static func lanes(_ starts: [Double], until drawn: [Double]) -> [(place: Int, of: Int)] {
    var lanes = starts.map { _ in (place: 0, of: 1) }
    var group: [Int] = []
    var until = 0.0
    var ends: [Double] = []
    func close() {
      for index in group { lanes[index].of = max(ends.count, 1) }
      (group, ends) = ([], [])
    }
    for (index, (start, end)) in zip(starts, drawn).enumerated() {
      if start >= until { close() }
      if let free = ends.firstIndex(where: { $0 <= start }) {
        lanes[index].place = free
        ends[free] = end
      } else {
        lanes[index].place = ends.count
        ends.append(end)
      }
      group.append(index)
      until = max(until, end)
    }
    close()
    return lanes
  }
}

/// The hours of one day with its blocks, and a line where it is now.
struct DayHours: View {
  let words: CalendarWords
  /// From when on the view says that the day is free.
  let free: Double?
  @ScaledMetric(relativeTo: .subheadline) private var letter: CGFloat = 1

  var body: some View {
    let events = words.events
    let plan = DayPlan(events, free: free, letter: max(letter, 1))
    ZStack(alignment: .topLeading) {
      ForEach(plan.from...plan.to, id: \.self) { hour in
        HourLine(words: words.clock.time(hour * 60)).offset(y: y(Double(hour), plan))
      }
      ForEach(Array(events.enumerated()), id: \.offset) { index, event in
        let place = plan.places[index]
        let until = place.isGrown ? words.until(event) : nil
        DayBlock(
          event: event,
          detail: [until, event.detail].compactMap(\.self).nonEmpty?.joined(separator: ", "),
          place: place
        )
        .modifier(InLane(place: place.lane, of: place.of))
        .offset(y: place.top + KitSize.dayTop + KitSize.blockTop)
      }
      if let now = words.now, now >= Double(plan.from), now <= Double(plan.to) {
        NowLine().offset(y: y(now, plan) + KitSize.dayTop - KitSize.now / 2)
      }
    }
    .frame(
      maxWidth: .infinity,
      minHeight: CGFloat(plan.to - plan.from) * plan.hour + KitSize.dayTop * 2,
      alignment: .topLeading
    )
    .accessibilityElement(children: .contain)
  }

  private func y(_ hour: Double, _ plan: DayPlan) -> CGFloat {
    CGFloat(hour - Double(plan.from)) * plan.hour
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
  let place: DayPlan.Place
  @Environment(\.kitBot) private var bot
  @Environment(\.kitTap) private var tap
  @Environment(KitModel.self) private var model

  var body: some View {
    if let action = model.action(event.action) {
      Button {
        tap(action, row: event.id)
      } label: {
        block(opens: true)
      }
      .buttonStyle(RowStyle())
      .accessibilityHint(Text(verbatim: action.label))
    } else {
      block(opens: false)
    }
  }

  private func block(opens: Bool) -> some View {
    let isLead = event.isPick
    let tint = BotTint(bot.colour)
    return HStack(alignment: .firstTextBaseline, spacing: Space.tight) {
      Text(verbatim: event.title).letters(place.isTight ? .blockTight : .block)
        .foregroundStyle(Tint.ink).lineLimit(1).layoutPriority(1)
      if let detail {
        Text(verbatim: detail).letters(place.isTight ? .blockTight : .small)
          .fontWeight(.regular).foregroundStyle(Tint.text2).lineLimit(1)
      }
      if opens {
        Spacer(minLength: 0)
        Image(systemName: "chevron.right").font(KitSymbol.chevron).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, Space.m)
    .padding(.vertical, place.isTight ? 0 : isLow ? Space.hair : Space.tight)
    .frame(
      maxWidth: .infinity, minHeight: place.height, maxHeight: place.height, alignment: .topLeading
    )
    .background(alignment: .leading) {
      ZStack(alignment: .leading) {
        isLead ? tint.lead : BotTint.block
        if isLead { LeadEdge(corner: corner).fill(tint.full, style: FillStyle(eoFill: true)) }
      }
    }
    .clipShape(.kit(corner))
    .accessibilityElement(children: .combine)
  }

  private var isLow: Bool { place.height < KitSize.blockSmall }

  private var corner: CGFloat {
    isLow ? min(KitCorner.blockSmall, place.height / 3) : KitCorner.block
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
