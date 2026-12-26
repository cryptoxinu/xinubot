import SwiftUI
import XinuCompat

/// Distances and sizes of a screen that a bot composed. The kit alone knows them: a view has no word for any.
public enum KitSpace {
  public static var card: CGFloat { Compat.grown(14) }
  public static var page: CGFloat { Compat.grown(20) }
  public static var macPage: CGFloat { Compat.grown(22) }
  public static var panel: CGFloat { Compat.grown(20) }
  /// Between the two columns of the Mac, and of its panel.
  public static var columns: CGFloat { Compat.grown(48) }
  public static var panelColumns: CGFloat { Compat.grown(28) }
  /// Between a heading and what it stands over.
  public static var heading: CGFloat { Compat.grown(6) }
  public static var stats: CGFloat { Compat.grown(12) }
  public static var key: CGFloat { Compat.grown(16) }
  public static var row: CGFloat { Compat.grown(12) }
  public static var edgeTop: CGFloat { Compat.grown(16) }
  public static var edgeSide: CGFloat { Compat.grown(16) }
  public static var edgeBottom: CGFloat { Compat.grown(14) }
  public static var cells: CGFloat { Compat.grown(5) }
  public static var cellsSmall: CGFloat { Compat.grown(3) }
  public static var months: CGFloat { Compat.grown(18) }
  public static var event: CGFloat { Compat.grown(16) }
  public static var leg: CGFloat { Compat.grown(14) }
  /// Brings the smaller letters of a time to the line of its title.
  public static var eventTime: CGFloat { Compat.grown(1.5) }
  /// Two names under an axis never come closer.
  public static var axisNames: CGFloat { Compat.grown(6) }
  /// A leading number stands close under its label and lets its note breathe; one that has no label more so.
  public static var leadLift: CGFloat { Compat.grown(-2) }
  public static var countLift: CGFloat { Compat.grown(-5) }
  public static var leadNote: CGFloat { Compat.grown(10) }
  public static var countNote: CGFloat { Compat.grown(20) }
  public static var nameNote: CGFloat { Compat.grown(1) }
  /// What a piece of work is stands close under the head of its card.
  public static var workLift: CGFloat { Compat.grown(-6) }
  /// Between a word and the arrow behind it.
  public static var arrow: CGFloat { Compat.grown(6) }
  /// The knob of a slider has air of its own.
  public static var slider: CGFloat { Compat.grown(-14) }
  /// Over the name of the first group of a table.
  public static var firstGroup: CGFloat { Compat.grown(14) }
  public static var sign: CGFloat { Compat.grown(5) }
  public static var read: CGFloat { Compat.grown(3) }
  public static var chip: CGFloat { Compat.grown(Compat.isPhone ? 14 : 12) }
  public static var chipMarked: CGFloat { Compat.grown(Compat.isPhone ? 10 : 9) }
  public static var empty: CGFloat { Compat.grown(3) }
  public static var emptyTitle: CGFloat { Compat.grown(5) }
  /// Around the chosen part of a segment.
  public static var segment: CGFloat { Compat.grown(3) }
  /// Before a tag, and inside it.
  public static var tag: CGFloat { Compat.grown(7) }
  /// Above and below a row, and a low one.
  public static var rowEdge: CGFloat { Compat.grown(Compat.isPhone ? 5 : 3) }
  public static var rowEdgeSmall: CGFloat { Compat.grown(3) }
  /// A key stands nearer to its chart than a block to a block.
  public static var keyLift: CGFloat { Compat.grown(10) }
}

public enum KitSize {
  /// The first of two columns of a page on the Mac.
  public static var firstColumn: CGFloat { Compat.grown(520) }
  /// Lines and tables are not drawn out over a wide window.
  public static var oneColumn: CGFloat { Compat.grown(640) }
  /// Both columns and what lies between them.
  public static var pageWide: CGFloat { Compat.grown(860) }
  /// A page and the air around it, in a window that is large enough.
  public static var pageWidest: CGFloat { Compat.grown(1000) }
  public static var panelFirstColumn: CGFloat { Compat.grown(320) }

  public static var row: CGFloat { Compat.grown(Compat.isPhone ? 52 : 44) }
  public static var rowSmall: CGFloat { Compat.grown(44) }
  public static var rowLead: CGFloat { Compat.grown(36) }
  public static var rowLeadLargest: CGFloat { Compat.grown(56) }
  public static var rowMark: CGFloat { Compat.grown(24) }
  public static var rowTime: CGFloat { Compat.grown(44) }
  /// A time that is said in words breaks into lines from here on.
  public static var timeMost: CGFloat { Compat.grown(72) }
  /// What stands beside a name is not made narrower than this.
  public static var besideLeast: CGFloat { Compat.grown(88) }
  public static var rowNumber: CGFloat { Compat.grown(16) }
  public static var tick: CGFloat { Compat.grown(24) }
  public static var tickLargest: CGFloat { Compat.grown(40) }
  public static let ring: CGFloat = 1.5
  public static var hollow: CGFloat { Compat.grown(10) }
  public static var spark: CGSize {
    CGSize(width: Compat.grown(48), height: Compat.grown(22))
  }
  public static let sparkLine: CGFloat = 1.5
  public static var meter: CGFloat { Compat.grown(6) }
  public static var meterSmall: CGFloat { Compat.grown(44) }
  public static var score: CGFloat { Compat.grown(22) }
  /// More than two screens of a phone. What is longer is laid out as it comes near the screen.
  public static let manyRows = 40
  /// A table that is no wider by its letters has room in the smallest window of the Mac.
  public static let tableSure: CGFloat = 400
  /// The room that the names of a table need beside its numbers.
  public static var tableName: CGFloat { Compat.grown(160) }
  public static var triangle: CGSize {
    CGSize(width: Compat.grown(10), height: Compat.grown(9))
  }

  public static var chartInCard: CGFloat { Compat.grown(88) }
  public static var chartLead: CGFloat { Compat.grown(Compat.isPhone ? 156 : 300) }
  public static var chart: CGFloat { Compat.grown(Compat.isPhone ? 128 : 170) }
  public static var chartNarrow: CGFloat { Compat.grown(150) }
  public static var axis: CGFloat { Compat.grown(40) }
  public static var axisBelow: CGFloat { Compat.grown(20) }
  /// How much of its line a figure of the axis needs, so that two do not touch.
  public static let labelLine: CGFloat = 0.95
  public static var axisAbove: CGFloat { Compat.grown(10) }
  /// The head of a chart in which one point is always read.
  public static var chartHead: CGFloat { Compat.grown(40) }
  /// A figure of an axis.
  public static var digit: CGFloat { Compat.grown(7) }
  public static let line: CGFloat = 2
  public static let lineQuiet: CGFloat = 2
  public static var bar: CGFloat { Compat.grown(22) }
  public static let barShare: CGFloat = 0.64
  public static var barCorner: CGFloat { Compat.grown(4) }
  public static var endDot: CGFloat { Compat.grown(7) }
  public static var readDot: CGFloat { Compat.grown(10) }
  public static let goalLine: CGFloat = 1.2
  public static let goalDash: [CGFloat] = [1, 5]
  public static var read: CGFloat { Compat.grown(38) }
  public static var keyDot: CGFloat { Compat.grown(8) }
  /// A piece of a line in the key, as long as its strokes need to be seen.
  public static var keyLine: CGFloat { Compat.grown(26) }
  /// The third line of a chart and those after it. A cap adds the width of the line to every stroke.
  public static let lineDash: [CGFloat] = [6, 5]
  public static let lineDots: [CGFloat] = [0.5, 5]
  public static let lineDashDot: [CGFloat] = [8, 5, 0.5, 5]
  public static let lineLong: [CGFloat] = [14, 5]
  /// The longest name at the end of a line, where a chart is not wide.
  public static var endName: CGFloat { Compat.grown(74) }

  public static var eventTime: CGFloat { Compat.grown(40) }
  public static var eventMark: CGFloat { Compat.grown(22) }
  public static var eventDone: CGFloat { Compat.grown(18) }
  public static let rail: CGFloat = 2
  public static let railDash: [CGFloat] = [0.1, 4]

  /// The width of a page on which so many days still stand side by side.
  public static let daysInRow = 10
  public static var day: CGFloat { Compat.grown(44) }
  public static var dayDisc: CGFloat { Compat.grown(36) }
  public static var dayDot: CGFloat { Compat.grown(5) }
  public static var cell: CGFloat { Compat.grown(38) }
  public static var cellInCard: CGFloat { Compat.grown(34) }
  public static var cellSmall: CGFloat { Compat.grown(20) }
  public static let today: CGFloat = 1.5
  public static var todayGap: CGFloat { Compat.grown(2.25) }
  /// The hours that a day shows at least, half a label above and below them.
  public static let dayFrom = 8
  public static let dayTo = 18
  public static var dayTop: CGFloat { Compat.grown(5) }
  public static var blockTop: CGFloat { Compat.grown(1.5) }
  public static var hour: CGFloat { Compat.grown(Compat.isPhone ? 30 : 42) }
  public static var hourLabel: CGFloat { Compat.grown(38) }
  public static var hourLine: CGFloat { Compat.grown(46) }
  public static var block: CGFloat { Compat.grown(54) }
  /// What the words of a block need, and what they need in smaller letters.
  public static var blockLeast: CGFloat { Compat.grown(24) }
  public static var blockTight: CGFloat { Compat.grown(15) }
  /// Between a block and one that follows at once.
  public static var blockGap: CGFloat { Compat.grown(3) }
  /// A day with short events is drawn taller, up to this.
  public static var hourMost: CGFloat { Compat.grown(72) }
  public static var blockSmall: CGFloat { Compat.grown(32) }
  public static var blockLead: CGFloat { Compat.grown(3) }
  public static let now: CGFloat = 1.5
  public static var nowDot: CGFloat { Compat.grown(8) }

  public static var chip: CGFloat { Compat.grown(Compat.isPhone ? 36 : 30) }
  public static var segment: CGFloat { Compat.grown(Compat.isPhone ? 36 : 30) }
  public static var segmentWidest: CGFloat { Compat.grown(260) }
  public static let outline: CGFloat = 1
  public static var stripItem: CGFloat { Compat.grown(240) }
  public static var fieldFew: CGFloat { Compat.grown(64) }
  public static var track: CGFloat { Compat.grown(4) }
  public static var thumb: CGFloat { Compat.grown(28) }
  public static var stepSide: CGFloat { Compat.grown(40) }
  public static var stepNumber: CGFloat { Compat.grown(30) }
  public static var pillSmall: CGFloat { Compat.grown(32) }

  public static var handle: CGFloat { Compat.grown(36) }
  public static let divider: CGFloat = 2
  public static var caption: CGFloat { Compat.grown(24) }
  public static var picture: CGFloat { Compat.grown(200) }
  public static var pictureOne: CGFloat { Compat.grown(170) }
  public static var pictureLarge: CGFloat { Compat.grown(300) }
  public static var pictureInRow: CGFloat { Compat.grown(132) }
  public static var emptyAvatar: CGFloat { Compat.grown(44) }
  /// A kept view on Home.
  public static var tile: CGSize { CGSize(width: Compat.grown(150), height: Compat.grown(132)) }
  public static var tileAvatar: CGFloat { Compat.grown(22) }
  public static let tileMost: CGFloat = 1.2
  public static let tileShrink: CGFloat = 0.75
  public static var waitingAvatar: CGFloat { Compat.grown(24) }
  public static var waitingChart: CGFloat { Compat.grown(96) }
  public static var waitingLabel: CGSize {
    CGSize(width: Compat.grown(92), height: Compat.grown(13))
  }
  public static var waitingLead: CGSize {
    CGSize(width: Compat.grown(190), height: Compat.grown(34))
  }
  public static var waitingNote: CGSize {
    CGSize(width: Compat.grown(150), height: Compat.grown(13))
  }
  public static var noteLine: CGFloat { Compat.grown(18) }
  public static var tag: CGFloat { Compat.grown(20) }
}

public enum KitCorner {
  public static var letters: CGFloat { Compat.grown(10) }
  public static var read: CGFloat { Compat.grown(10) }
  public static var cell: CGFloat { Compat.grown(10) }
  public static var cellSmall: CGFloat { Compat.grown(6) }
  public static var block: CGFloat { Compat.grown(12) }
  public static var blockSmall: CGFloat { Compat.grown(10) }
  public static var bar: CGFloat { Compat.grown(3) }
  public static var waiting: CGFloat { Compat.grown(7) }
  public static var note: CGFloat { Compat.grown(14) }
  public static var picture: CGFloat { Compat.grown(19) }
}

public enum KitFade {
  /// Bars that do not stand out where others do.
  public static let quietBar = 0.26
  public static let area = 0.2
}
