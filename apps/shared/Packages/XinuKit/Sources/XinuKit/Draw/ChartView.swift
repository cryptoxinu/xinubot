import Look
import SwiftUI
import XinuProtocol

/// Lines, an area or bars with an axis that the kit works out, and one point that a finger reads.
struct ChartView: View {
  let block: ChartBlock
  @Environment(KitModel.self) private var model

  var body: some View {
    WithClock { clock in
      ChartBody(
        words: ChartWords(block, from: Rules.first(of: block, state: model.ruling), clock),
        reading: Binding(
          get: { model.reading[block.id] }, set: { model.reading[block.id] = $0 }))
    }
  }
}

struct ChartBody: View {
  let words: ChartWords
  @Binding var reading: Int?

  var body: some View {
    VStack(alignment: .leading, spacing: KitSpace.keyLift) {
      // An axis has room for a few letters. What it says is said in words too, and as sound.
      ChartPicture(words: words, reading: $reading)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      if !key.isEmpty { ChartKey(items: key) }
    }
  }

  private var key: [ChartKey.Item] {
    if words.isBars, !words.picked.isEmpty {
      return [
        .init(name: words.block.means ?? words.lines.first?.name ?? "", look: .loud),
        .init(name: words.others, look: SeriesLook(tone: .weak, width: 0, dash: [])),
      ]
    }
    guard words.lines.count > 1 else { return [] }
    return words.lines.enumerated().map { place, line in
      let name = [line.name, words.change(line)].compactMap(\.self).joined(separator: " ")
      return .init(name: name, look: words.looks[place], isLine: words.hasEndNames)
    }
  }
}

private struct ChartPicture: View {
  let words: ChartWords
  @Binding var reading: Int?
  @Environment(\.kitForm) private var form
  @Environment(\.kitIsGrouped) private var isGrouped
  @Environment(\.kitBot) private var bot
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .caption) private var letter: CGFloat = 1
  @State private var width: CGFloat = 0

  var body: some View {
    Canvas { context, place in draw(&context, plan(place)) }
      .frame(height: height)
      .overlay(alignment: .topLeading) {
        GeometryReader { place in
          if let shown { ReadOut(words: words, plan: plan(place.size), index: shown, y: readTop) }
        }
        // The points are counted from the left, as the lines are drawn.
        .environment(\.layoutDirection, .leftToRight)
      }
      .contentShape(.rect)
      .simultaneousGesture(read, including: form == .card ? .none : .all)
      .onContinuousHover { hover($0) }
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        width = $0
      }
      .animation(Motion.unless(reduceMotion), value: words.count)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: words.spoken))
      .accessibilityAddTraits(.isImage)
      .accessibilityChartDescriptor(ChartSound(words: words))
  }

  // MARK: Sizes

  private var height: CGFloat {
    let own =
      form == .card
      ? KitSize.chartInCard : isGrouped || form == .panel ? KitSize.chart : KitSize.chartLead
    return own + head + (letter - 1) * KitSize.axisBelow
  }

  /// Room over the chart for the words of a point. In usual letters they float up over the line where they must.
  private var head: CGFloat {
    let isTall = form != .card && !words.isBars && size.isAccessibilitySize
    return standing != nil || isTall ? KitSize.chartHead * letter : 0
  }

  /// A point of a line that stands out is always read.
  private var standing: Int? { words.isBars || form == .card ? nil : words.picked.min() }
  private var shown: Int? {
    // A card is a picture of the chart; it is read on the page.
    form == .card
      ? nil
      : (reading ?? standing).flatMap { words.points.indices.contains($0) ? $0 : nil }
  }
  private var readTop: CGFloat { head == 0 ? Space.xs : 0 }

  private func plan(_ place: CGSize) -> ChartPlan {
    let widest = words.steps.ticks.map { words.step($0).count }.max() ?? 0
    let side = max(KitSize.axis, CGFloat(widest) * KitSize.digit * letter + Space.tight)
    let top = max(head, KitSize.axisAbove * letter)
    let below = KitSize.axisBelow * letter
    return ChartPlan(
      steps: words.steps, count: words.count,
      plot: CGRect(
        x: 0, y: top, width: max(place.width - side - endNames(place), 1),
        height: max(place.height - top - below, 1)),
      isBars: words.isBars)
  }

  /// The room between the lines and the axis for their names. A name is cut there, and whole in the key.
  private func endNames(_ place: CGSize) -> CGFloat {
    guard words.hasEndNames else { return 0 }
    let longest = CGFloat(words.lines.map(\.name.count).max() ?? 0) * KitSize.digit * letter
    let most = max(KitSize.endName * letter, place.width / 5)
    let wide = min(longest, most) + Space.tight
    return wide <= place.width / 3 ? wide : 0
  }

  // MARK: Reading

  /// A tap reads one point until the next tap; a finger that moves sideways reads along the line. One that moves up or
  /// down scrolls the page.
  private var read: some Gesture {
    SpatialTapGesture().onEnded { tap in
      if reading == nil { move(tap.location.x) } else { reading = nil }
    }
    .exclusively(
      before: DragGesture(minimumDistance: Space.ten)
        .onChanged { drag in
          if abs(drag.translation.width) > abs(drag.translation.height) || reading != nil {
            move(drag.location.x)
          }
        }
        .onEnded { _ in reading = nil })
  }

  private func move(_ x: CGFloat) {
    let next = plan(CGSize(width: width, height: height)).index(at: x)
    if next != reading { reading = next }
  }

  private func hover(_ phase: HoverPhase) {
    guard form != .card else { return }
    switch phase {
    case .active(let place): move(place.x)
    case .ended: reading = nil
    }
  }

  // MARK: Drawing

  private func draw(_ context: inout GraphicsContext, _ plan: ChartPlan) {
    let tint = BotTint(bot.colour)
    let plot = plan.plot
    let ticks = words.steps.ticks
    let rise = ticks.count > 1 ? abs(plan.y(ticks[0]) - plan.y(ticks[1])) : .infinity
    let every = max(
      1, Rules.whole((size(of: "0", context).height * KitSize.labelLine / rise).rounded(.up)))
    for (place, value) in ticks.enumerated() {
      let y = plan.y(value)
      context.stroke(
        Path { path in
          path.move(to: CGPoint(x: 0, y: y))
          path.addLine(to: CGPoint(x: plot.maxX, y: y))
        }, with: .color(Tint.hairline), lineWidth: Size.line)
      guard place.isMultiple(of: every) else { continue }
      context.draw(
        label(words.step(value)), at: CGPoint(x: context.clipBoundingRect.maxX, y: y),
        anchor: .trailing)
    }
    for name in placed(context, plan) {
      context.draw(
        label(name.words), at: CGPoint(x: name.from, y: context.clipBoundingRect.maxY),
        anchor: .bottomLeading)
    }
    if words.isBars {
      bars(context, plan, tint)
    } else {
      lines(context, plan, tint)
      nameEnds(context, plan)
    }
    if let goal = words.block.goal {
      let y = plan.y(goal)
      context.stroke(
        Path { path in
          path.move(to: CGPoint(x: 0, y: y))
          path.addLine(to: CGPoint(x: plot.maxX, y: y))
        }, with: .color(Tint.ink),
        style: StrokeStyle(lineWidth: KitSize.goalLine, lineCap: .round, dash: KitSize.goalDash))
    }
  }

  private func label(_ words: String) -> Text {
    Text(verbatim: words).font(KitLetters.axis.face).foregroundStyle(Tint.text2)
  }

  private func bars(_ context: GraphicsContext, _ plan: ChartPlan, _ tint: BotTint) {
    let shown = Swift.zip(words.lines, words.looks).filter { !$0.0.values.isEmpty }
    let slot = plan.plot.width / CGFloat(max(plan.count, 1))
    let wide = min(KitSize.bar * CGFloat(shown.count), slot * KitSize.barShare)
    let bar = wide / CGFloat(max(shown.count, 1))
    let zero = plan.y(max(0, words.steps.low))
    for (line, (series, look)) in shown.enumerated() {
      for (index, value) in series.values.enumerated() {
        guard let value else { continue }
        let y = plan.y(value)
        let corner = min(KitSize.barCorner, bar / 2, abs(zero - y) / 2)
        let place = CGRect(
          x: plan.x(index) - wide / 2 + CGFloat(line) * bar, y: min(y, zero), width: bar,
          height: abs(zero - y))
        let isUp = value >= 0
        let path = UnevenRoundedRectangle(
          topLeadingRadius: isUp ? corner : 0, bottomLeadingRadius: isUp ? 0 : corner,
          bottomTrailingRadius: isUp ? 0 : corner, topTrailingRadius: isUp ? corner : 0
        ).path(in: place)
        let isWeak = !words.picked.isEmpty && !words.picked.contains(index) && reading != index
        let colour = words.picked.isEmpty ? look.colour(tint) : tint.full
        context.fill(path, with: .color(isWeak ? colour.opacity(KitFade.quietBar) : colour))
      }
    }
  }

  private func lines(_ context: GraphicsContext, _ plan: ChartPlan, _ tint: BotTint) {
    for (place, series) in words.lines.enumerated().reversed() {
      let look = words.looks[place]
      let colour = look.colour(tint)
      let runs = Self.runs(series.values)
      for run in runs {
        let path = Path { path in
          for (at, point) in run.enumerated() {
            let to = CGPoint(x: plan.x(point.index), y: plan.y(point.value))
            if at == 0 { path.move(to: to) } else { path.addLine(to: to) }
          }
        }
        if words.block.kind == .area, place == 0, let first = run.first, let last = run.last {
          var ground = path
          ground.addLine(to: CGPoint(x: plan.x(last.index), y: plan.plot.maxY))
          ground.addLine(to: CGPoint(x: plan.x(first.index), y: plan.plot.maxY))
          ground.closeSubpath()
          let top = run.map { plan.y($0.value) }.min() ?? plan.plot.minY
          context.fill(
            ground,
            with: .linearGradient(
              Gradient(colors: [colour.opacity(KitFade.area), colour.opacity(0)]),
              startPoint: CGPoint(x: 0, y: top), endPoint: CGPoint(x: 0, y: plan.plot.maxY)))
        }
        context.stroke(path, with: .color(colour), style: look.stroke)
      }
      if look == .loud, standing == nil, let last = runs.last?.last {
        let side = KitSize.endDot
        context.fill(
          Path(
            ellipseIn: CGRect(
              x: plan.x(last.index) - side / 2, y: plan.y(last.value) - side / 2, width: side,
              height: side)), with: .color(colour))
      }
    }
  }

  /// The name of each line beside its last point.
  private func nameEnds(_ context: GraphicsContext, _ plan: ChartPlan) {
    let room = endNames(CGSize(width: context.clipBoundingRect.width, height: 0)) - Space.tight
    guard room > 0 else { return }
    let ends = words.lines.compactMap { line in
      line.values.last { $0 != nil }.flatMap(\.self).map { (name: line.name, y: plan.y($0)) }
    }
    let height = size(of: "0", context).height
    let places = EndNames.places(
      ends.map(\.y), height: height, low: plan.plot.minY, high: plan.plot.maxY)
    for (end, middle) in Swift.zip(ends, places) {
      context.draw(
        label(end.name),
        in: CGRect(
          x: plan.plot.maxX + Space.tight, y: middle - height / 2, width: room, height: height))
    }
  }

  private func size(of words: String, _ context: GraphicsContext) -> CGSize {
    context.resolve(label(words)).measure(in: context.clipBoundingRect.size)
  }

  private struct AxisName {
    let words: String
    let from: CGFloat
    let to: CGFloat
  }

  /// The names under the axis that have room: all, or every second, third or fourth one, and always the last.
  private func placed(_ context: GraphicsContext, _ plan: ChartPlan) -> [AxisName] {
    let wide = context.clipBoundingRect.maxX
    let all = words.names.map { name in
      let (x, wide) = (plan.x(name.index), size(of: name.words, context).width)
      let from =
        switch name.side {
        case .start: x
        case .end: min(x, plan.plot.maxX) - wide
        case .middle: x - wide / 2
        }
      return AxisName(words: name.words, from: max(from, 0), to: max(from, 0) + wide)
    }
    guard let last = all.last else { return [] }
    if words.isEven {
      let whole = all.filter { $0.to <= wide }
      for every in 1...max(whole.count, 1) {
        let some = whole.enumerated().filter { $0.offset.isMultiple(of: every) }.map(\.element)
        if stand(some) { return some }
      }
    }
    for every in 1...max(all.count, 1) {
      let some = all.dropLast().enumerated().filter {
        $0.offset.isMultiple(of: every) && $0.element.to + KitSpace.axisNames <= last.from
      }.map(\.element)
      if stand(some) { return some + [last] }
    }
    return [last]
  }

  /// Whether no two of them touch.
  private func stand(_ names: [AxisName]) -> Bool {
    zip(names, names.dropFirst()).allSatisfy { $0.to + KitSpace.axisNames <= $1.from }
  }

  /// Where nothing was measured the line breaks.
  private static func runs(_ values: [Double?]) -> [[(index: Int, value: Double)]] {
    var runs: [[(index: Int, value: Double)]] = [[]]
    var before = -1
    let gaps = values.indices.filter { values[$0] == nil }
    for index in Rules.thinned(values, max: 400) {
      guard let value = values[index] else { continue }
      let point = (index: index, value: value)
      if gaps.contains(where: { $0 > before && $0 < point.index }), !runs[runs.count - 1].isEmpty {
        runs.append([])
      }
      runs[runs.count - 1].append(point)
      before = point.index
    }
    return runs.filter { !$0.isEmpty }
  }
}

/// What each tone of a chart means.
struct ChartKey: View {
  struct Item {
    let name: String
    let look: SeriesLook
    /// Drawn as a piece of its line, else as a dot.
    var isLine = false
  }

  let items: [Item]
  @Environment(\.kitBot) private var bot

  var body: some View {
    Sentence(gap: KitSpace.key, line: 0) {
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
        HStack(spacing: Space.tight) {
          sign(item)
          Text(verbatim: item.name).letters(.smallNumbers).foregroundStyle(Tint.text2)
        }
      }
    }
    .accessibilityHidden(true)
  }

  @ViewBuilder private func sign(_ item: Item) -> some View {
    let colour = item.look.colour(BotTint(bot.colour))
    if item.isLine {
      Across().stroke(colour, style: item.look.stroke)
        .frame(width: KitSize.keyLine, height: KitSize.keyDot)
    } else {
      Circle().fill(colour).frame(width: KitSize.keyDot, height: KitSize.keyDot)
    }
  }
}

private struct Across: Shape {
  func path(in rect: CGRect) -> Path {
    Path { path in
      path.move(to: CGPoint(x: rect.minX, y: rect.midY))
      path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
    }
  }
}

/// The point under the finger, with its day and its value on a small raised label.
private struct ReadOut: View {
  let words: ChartWords
  let plan: ChartPlan
  let index: Int
  let y: CGFloat
  @Environment(\.kitBot) private var bot

  var body: some View {
    let x = plan.x(index)
    let value = words.main?.values.indices.contains(index) == true ? words.main?.values[index] : nil
    let lines =
      words.isBars
      ? []
      : words.lines.flatMap { line in
        line.values.enumerated().compactMap { at, value in
          value.map { CGPoint(x: plan.x(at), y: plan.y($0)) }
        }
      }
    let place = ReadPlace(x: x, y: y, right: plan.plot.maxX, lines: lines)
    ZStack(alignment: .topLeading) {
      // The words cover the head of the line.
      Rectangle().fill(Tint.faint)
        .frame(width: KitSize.outline, height: plan.plot.height)
        .offset(x: x - 0.5, y: plan.plot.minY)
      if let value, !words.isBars {
        Circle().fill(BotTint(bot.colour).full)
          .stroke(Tint.raised, lineWidth: KitSize.line)
          .frame(width: KitSize.readDot, height: KitSize.readDot)
          .offset(x: x - KitSize.readDot / 2, y: plan.y(value) - KitSize.readDot / 2)
      }
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: words.title(index)).letters(.axis).foregroundStyle(Tint.text2)
        Text(verbatim: value.map(words.said) ?? "\u{2013}").letters(.readValue)
          .foregroundStyle(Tint.ink)
      }
      .fixedSize()
      .padding(.horizontal, Space.ten).padding(.vertical, KitSpace.read)
      .frame(minHeight: KitSize.read)
      .lifted(.card, in: .kit(KitCorner.read))
      .alignmentGuide(.top) { -place.top($0.width, $0.height) }
      .alignmentGuide(.leading) { -place.left($0.width) }
    }
    .accessibilityHidden(true)
  }
}

/// The points of a chart as sound.
struct ChartSound: AXChartDescriptorRepresentable {
  let words: ChartWords

  func makeChartDescriptor() -> AXChartDescriptor {
    let names = words.points.map(words.clock.long)
    let across = AXCategoricalDataAxisDescriptor(title: "", categoryOrder: names)
    let up = AXNumericDataAxisDescriptor(
      title: words.block.unit ?? "", range: words.steps.low...words.steps.high,
      gridlinePositions: []
    ) { words.said($0) }
    return AXChartDescriptor(
      title: words.block.title, summary: words.spoken, xAxis: across, yAxis: up,
      additionalAxes: [],
      series: words.lines.map { line in
        AXDataSeriesDescriptor(
          name: line.name, isContinuous: !words.isBars,
          dataPoints: Rules.thinned(line.values).filter { $0 < names.count }.compactMap { index in
            line.values[index].map { AXDataPoint(x: names[index], y: $0) }
          })
      })
  }
}

/// A line as small as a word, with no axis.
struct Spark: View {
  let values: [Double]
  @Environment(\.kitBot) private var bot

  var body: some View {
    let (low, high) = (values.min() ?? 0, values.max() ?? 1)
    let falls = (values.last ?? 0) < (values.first ?? 0)
    SparkLine(values: values, low: low, high: max(high, low + .ulpOfOne))
      .stroke(
        falls ? Tint.danger : BotTint(bot.colour).full,
        style: StrokeStyle(lineWidth: KitSize.sparkLine, lineCap: .round, lineJoin: .round)
      )
      .frame(width: KitSize.spark.width, height: KitSize.spark.height)
      .accessibilityHidden(true)
  }
}

private struct SparkLine: Shape {
  /// Time runs to the right in a chart, whichever way the words run. Turned round, a gain would be a loss.
  var layoutDirectionBehavior: LayoutDirectionBehavior { .fixed }
  let values: [Double]
  let low: Double
  let high: Double

  func path(in rect: CGRect) -> Path {
    let inner = rect.insetBy(dx: 0, dy: Space.hair)
    return Path { path in
      guard values.count > 1 else { return }
      for (index, value) in values.enumerated() {
        let point = CGPoint(
          x: inner.minX + CGFloat(index) * inner.width / CGFloat(values.count - 1),
          y: inner.maxY - CGFloat((value - low) / (high - low)) * inner.height)
        if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
      }
    }
  }
}
