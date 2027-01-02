import CoreGraphics
import Look
import SwiftUI

/// How one series is drawn, in the chart and in its key. Two series are told apart without their colour: lines by their
/// strokes, bars by their order.
struct SeriesLook: Equatable {
  enum Tone { case full, weak, quiet, grey, pale }
  let tone: Tone
  let width: CGFloat
  /// Nothing for a line without gaps.
  let dash: [CGFloat]

  /// The series that the chart is about.
  static let loud = SeriesLook(tone: .full, width: KitSize.line, dash: [])
  private static let lines = [
    SeriesLook(tone: .quiet, width: KitSize.lineQuiet, dash: []),
    SeriesLook(tone: .grey, width: KitSize.lineQuiet, dash: KitSize.lineDash),
    SeriesLook(tone: .grey, width: KitSize.lineQuiet, dash: KitSize.lineDots),
    SeriesLook(tone: .grey, width: KitSize.lineQuiet, dash: KitSize.lineDashDot),
    SeriesLook(tone: .grey, width: KitSize.lineQuiet, dash: KitSize.lineLong),
  ]
  private static let bars: [Tone] = [.quiet, .weak, .grey, .pale]

  /// The looks of all series, in their order. The first is the loud one, unless the bot calls it quiet.
  static func all(isQuiet: [Bool], isBars: Bool) -> [SeriesLook] {
    var next = 0
    return isQuiet.enumerated().map { place, quiet in
      if place == 0, !quiet { return loud }
      defer { next += 1 }
      if isBars {
        return SeriesLook(tone: bars[next % bars.count], width: KitSize.line, dash: [])
      }
      return lines[next % lines.count]
    }
  }

  func colour(_ tint: BotTint) -> Color {
    switch tone {
    case .full: tint.full
    case .weak: tint.full.opacity(KitFade.quietBar)
    case .quiet: Tint.faint
    case .grey: Tint.text2
    case .pale: Tint.hairline
    }
  }

  var stroke: StrokeStyle {
    StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round, dash: dash)
  }
}

/// Where the names at the ends of the lines stand: each at the height of its line, and no two on each other.
enum EndNames {
  /// The middles of names of one height, for lines that end at `ends`. They stay between `low` and `high`.
  static func places(_ ends: [CGFloat], height: CGFloat, low: CGFloat, high: CGFloat) -> [CGFloat] {
    guard !ends.isEmpty else { return [] }
    let order = ends.indices.sorted { (ends[$0], $0) < (ends[$1], $1) }
    // Where there is too little room for all they share what is there.
    let step = min(height, (high - low) / CGFloat(ends.count))
    var middles = ends
    var above = low - step / 2
    for place in order {
      middles[place] = max(ends[place], above + step)
      above = middles[place]
    }
    var below = high + step / 2
    for place in order.reversed() {
      middles[place] = min(middles[place], below - step)
      below = middles[place]
    }
    return middles
  }
}
