import CoreGraphics
import Foundation
import Look

/// The steps of the axis. The kit works them out; a view has no field for them.
struct AxisSteps: Equatable {
  let ticks: [Double]
  var low: Double { ticks[0] }
  var high: Double { ticks[ticks.count - 1] }

  private static let usual: [Double] = [1, 2, 5, 10]
  /// Hours are read in halves and thirds of a day, not in tens.
  private static let hours: [Double] = [0.5, 1, 2, 3, 6, 12, 24]

  init(_ values: [Double], fromZero: Bool, hours: Bool = false, about count: Int = 3) {
    let values = values.map(Rules.sound)
    let (first, last) = (values.min() ?? 0, values.max() ?? 1)
    let low = fromZero ? min(0, first) : first
    let high = fromZero ? max(0, last) : last
    let raw = (high > low ? high - low : max(abs(high), 1)) / Double(count)
    // Steps that are too small beside the number itself would fall together.
    let least = max(raw, max(abs(low), abs(high)) * Self.finest, Self.finest)
    let step = hours ? Self.hours.first { $0 >= least } ?? Self.nice(least) : Self.nice(least)
    let from = (low / step).rounded(.down)
    let to = max((high / step).rounded(.up), from + 1)
    ticks = stride(from: from, through: to, by: 1).map { $0 * step }
  }

  private static let finest = 1e-9

  private static func nice(_ raw: Double) -> Double {
    let magnitude = pow(10, log10(raw).rounded(.down))
    let part = raw / magnitude
    let step = part < 1.5 ? 1 : part < 3 ? 2 : part < 7 ? 5 : 10.0
    return step * magnitude
  }
}

/// Where a value and a point stand inside the picture of a chart.
struct ChartPlan: Equatable {
  let steps: AxisSteps
  let count: Int
  let plot: CGRect
  let isBars: Bool

  func x(_ index: Int) -> CGFloat {
    guard count > 1 || isBars else { return plot.midX }
    return isBars
      ? plot.minX + (CGFloat(index) + 0.5) * plot.width / CGFloat(max(count, 1))
      : plot.minX + CGFloat(index) * plot.width / CGFloat(count - 1)
  }

  func y(_ value: Double) -> CGFloat {
    let share = (value - steps.low) / (steps.high - steps.low)
    return plot.maxY - CGFloat(share) * plot.height
  }

  /// The point under a finger.
  func index(at x: CGFloat) -> Int {
    guard count > 1 else { return 0 }
    let place =
      isBars
      ? (x - plot.minX) / plot.width * CGFloat(count) - 0.5
      : (x - plot.minX) / plot.width * CGFloat(count - 1)
    return min(max(Rules.whole(place.rounded()), 0), count - 1)
  }
}

/// Where the words of the point under a finger stand: over it, inside the chart, and never on a line.
struct ReadPlace: Sendable {
  let x: CGFloat
  /// Where they stand if no line comes up that far.
  let y: CGFloat
  let right: CGFloat
  /// Every point of every line.
  let lines: [CGPoint]

  func left(_ width: CGFloat) -> CGFloat { min(max(x - width / 2, 0), max(right - width, 0)) }

  func top(_ width: CGFloat, _ height: CGFloat) -> CGFloat {
    let under = left(width)...left(width) + width
    let highest = lines.filter { under.contains($0.x) }.map(\.y).min()
    return highest.map { min(y, $0 - height - KitSize.readDot / 2) } ?? y
  }
}

/// A name below the axis, and the side of its point it stands on.
struct AxisName: Equatable {
  enum Side { case start, middle, end }
  let index: Int
  let words: String
  var side = Side.middle
}

/// Which of many points are named below the axis: the first, then the round ones, never so many that two touch.
struct AxisNames {
  let clock: Clock

  func names(_ points: [Stamp], isBars: Bool) -> [AxisName] {
    guard points.count > 1 else {
      return points.enumerated().map { AxisName(index: $0.offset, words: clock.short($0.element)) }
    }
    let last = points.count - 1
    if points.allSatisfy(\.isDay) { return days(points.compactMap(\.date), last, isBars) }
    if Self.areTimes(points) { return times(points, last, isBars) }
    // Names of things stand under each of them, or under every second, third and so on.
    let step = max(1, Rules.whole((Double(points.count) / Double(Self.most)).rounded(.up)))
    return stride(from: 0, through: last, by: step).map {
      AxisName(index: $0, words: clock.short(points[$0]), side: side($0, last, isBars))
    }
  }

  private static let most = 8

  private func side(_ index: Int, _ last: Int, _ isBars: Bool) -> AxisName.Side {
    if isBars { return .middle }
    return index == 0 ? .start : index == last ? .end : .middle
  }

  private func days(_ dates: [Date], _ last: Int, _ isBars: Bool) -> [AxisName] {
    let span = clock.calendar.dateComponents([.day], from: dates[0], to: dates[last]).day ?? 0
    var names = [
      AxisName(index: 0, words: clock.shortDay(dates[0]), side: isBars ? .middle : .start)
    ]
    let far = Double(dates.count) / 6
    if span > 45 {
      for index in 1...last
      where clock.calendar.component(.month, from: dates[index])
        != clock.calendar.component(.month, from: dates[index - 1])
      {
        guard Double(index - names[names.count - 1].index) >= far else { continue }
        names.append(
          AxisName(
            index: index, words: dates[index].formatted(clock.style.month(.abbreviated)),
            side: side(index, last, isBars)))
      }
      return names
    }
    // A week apart, or half of the way where there are fewer days.
    let step = span >= 10 ? 7 : max(1, (last + 1) / 2)
    var index = step
    while Double(last - index) >= far {
      names.append(AxisName(index: index, words: clock.shortDay(dates[index])))
      index += step
    }
    let isToday = clock.calendar.isDate(dates[last], inSameDayAs: clock.now)
    names.append(
      AxisName(
        index: last, words: isToday ? KitWords.today : clock.shortDay(dates[last]), side: .end))
    return names
  }

  /// Hours stand at even distances, each at its own point, so that the way between two is always as long.
  private func times(_ points: [Stamp], _ last: Int, _ isBars: Bool) -> [AxisName] {
    let step = max(1, Rules.whole((Double(points.count) / Double(Self.most)).rounded(.up)))
    return stride(from: 0, through: last, by: step).map {
      AxisName(index: $0, words: clock.short(points[$0]), side: isBars ? .middle : .start)
    }
  }

  static func areTimes(_ points: [Stamp]) -> Bool { points.allSatisfy { $0.minute != nil } }
}
