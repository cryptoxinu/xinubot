import Foundation
import XinuProtocol

/// The numbers of a chart after the range was chosen, and every word that stands around them.
struct ChartWords {
  struct Line {
    let name: String
    let values: [Double?]
    let isQuiet: Bool
  }

  let block: ChartBlock
  /// What all of its lines are in: said by the chart, or by the lines.
  let unit: String?
  let clock: Clock
  let points: [Stamp]
  let lines: [Line]
  let isBars: Bool
  /// The places that stand out, and nothing where all are alike.
  let picked: Set<Int>
  let steps: AxisSteps
  /// How each line is drawn, here and in the key.
  let looks: [SeriesLook]

  /// `from` is the first point that the chosen span shows.
  init(_ block: ChartBlock, from first: Int = 0, _ clock: Clock) {
    self.block = block
    self.clock = clock
    let units = Set(block.series.compactMap { $0.unit ?? block.unit })
    unit = units.count > 1 ? nil : units.first ?? block.unit
    isBars = block.kind == .bars
    let names = block.x ?? []
    points = names.dropFirst(first).map(clock.stamp)
    lines = block.series.map { series in
      Line(
        name: series.name,
        values: (series.values ?? []).prefix(names.count).dropFirst(first).map(\.value),
        isQuiet: series.quiet == true)
    }
    let wanted = Set(block.pick ?? [])
    picked = Set(
      names.indices.filter { $0 >= first && wanted.contains(names[$0]) }.map { $0 - first })
    let known = lines.flatMap { $0.values.compactMap(\.self) } + (block.goal.map { [$0] } ?? [])
    looks = SeriesLook.all(isQuiet: lines.map(\.isQuiet), isBars: isBars)
    steps = AxisSteps(known, fromZero: isBars, hours: unit == "h")
  }

  var count: Int { points.count }
  var main: Line? { lines.first }
  /// Two lines are told apart by their weight. Of more, each has its name at its end.
  var hasEndNames: Bool { !isBars && lines.count > 2 && count > 1 }

  /// Whether the names under the axis keep their distances when some are left out.
  var isEven: Bool { count > 1 && AxisNames.areTimes(points) }

  var names: [AxisName] { AxisNames(clock: clock).names(points, isBars: isBars) }

  /// A step of the axis, as short as it can be said.
  func step(_ value: Double) -> String {
    let unit = unit.flatMap { $0.count <= 2 ? $0 : nil }
    if value == 0, unit != nil, isBars { return "" }
    let gap = steps.ticks.count > 1 ? abs(steps.ticks[1] - steps.ticks[0]) : 1
    if max(steps.high, -steps.low) >= 1_000_000 { return clock.short(value) }
    if max(steps.high, -steps.low) >= 10_000 {
      let decimals = gap < 1000 ? 1 : 0
      return clock.number(value / 1000, decimals: decimals) + "k"
    }
    let decimals = gap >= 1 && gap.rounded() == gap ? 0 : gap >= 0.1 ? 1 : 2
    return clock.amount(value, unit: unit, decimals: decimals)
  }

  func said(_ value: Double) -> String {
    let isFine = Said.isMoney(unit) && steps.high >= 100
    return clock.amount(value, unit: unit, decimals: isFine ? 2 : nil)
  }

  /// The words over a point that is read: "9 February", "12:00 · peak".
  func title(_ index: Int) -> String {
    let name = clock.long(points[index])
    guard !isBars, picked.contains(index), let means = block.means else { return name }
    return "\(name) · \(means)"
  }

  /// The place of each point in time, or nil where nothing says that they follow each other: "Food", "Rent".
  private var order: [Int]? {
    Order.places(block.x ?? []).map { Array($0.suffix(count)) }
  }

  /// The oldest and the newest point that a line has, where there are two and it is known which came first.
  private func ends(_ line: Line) -> (first: Int, last: Int)? {
    guard let order else { return nil }
    let known = zip(line.values, order).enumerated()
      .compactMap { place, point in point.0.map { _ in (place: place, at: point.1) } }
    guard let first = known.min(by: { $0.at < $1.at }),
      let last = known.max(by: { $0.at < $1.at }), first.at < last.at
    else { return nil }
    return (first.place, last.place)
  }

  /// How far a line came from its first to its last point. Only money is compared this way.
  func change(_ line: Line) -> String? {
    guard !isBars, lines.count > 1, Said.isMoney(unit),
      let ends = ends(line), let first = line.values[ends.first], first > 0,
      let last = line.values[ends.last]
    else { return nil }
    return clock.change(last / first - 1)
  }

  /// "14 nights" beside the heading makes "Other nights" of the rest.
  var others: String {
    let words = (block.aside?.bare(clock) ?? "").split(separator: " ", maxSplits: 1)
    guard words.count == 2, words[0].allSatisfy(\.isNumber) else { return KitWords.others }
    return KitWords.others(String(words[1]))
  }

  /// "Line chart. Your five, from 10,000 on 1 December to 10,412 today." What has no order is said one by one: "Costs:
  /// Food 412 EUR and Rent 900 EUR".
  var spoken: String {
    var parts = [KitWords.chart(block.kind)]
    if let title = block.title { parts.insert(title, at: 0) }
    for line in lines {
      if let ends = ends(line), let first = line.values[ends.first],
        let last = line.values[ends.last]
      {
        parts.append(
          KitWords.course(
            line.name, from: said(first), clock.long(points[ends.first]), to: said(last),
            clock.long(points[ends.last])))
        continue
      }
      let known = zip(points, line.values).compactMap { point, value in
        value.map { "\(clock.long(point)) \(said($0))" }
      }
      if !known.isEmpty { parts.append("\(line.name): \(clock.list(known))") }
    }
    if let goal = block.goal { parts.append("\(KitWords.goal) \(said(goal))") }
    if isBars, !picked.isEmpty {
      let names = picked.sorted().map { clock.long(points[$0]) }
      parts.append(
        [block.means, clock.list(names)].compactMap(\.self)
          .joined(separator: ": "))
    }
    return parts.joined(separator: ". ")
  }
}
