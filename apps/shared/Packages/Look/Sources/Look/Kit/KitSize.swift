import SwiftUI
import XinuCompat

/// Distances and sizes of a screen that a bot composed. The kit alone knows them: a view has no word for any.
public enum KitSpace {
  public static let card: CGFloat = 14
  public static let page: CGFloat = 20
  public static let macPage: CGFloat = 22
  public static let panel: CGFloat = 20
  /// Between the two columns of the Mac, and of its panel.
  public static let columns: CGFloat = 48
  public static let panelColumns: CGFloat = 28
  /// Between a heading and what it stands over.
  public static let heading: CGFloat = 6
  public static let stats: CGFloat = 12
  public static let key: CGFloat = 16
  public static let row: CGFloat = 12
  public static let edgeTop: CGFloat = 16
  public static let edgeSide: CGFloat = 16
  public static let edgeBottom: CGFloat = 14
  public static let cells: CGFloat = 5
  public static let cellsSmall: CGFloat = 3
  public static let months: CGFloat = 18
  public static let event: CGFloat = 16
  public static let leg: CGFloat = 14
  /// Brings the smaller letters of a time to the line of its title.
  public static let eventTime: CGFloat = 1.5
  /// Two names under an axis never come closer.
  public static let axisNames: CGFloat = 6
  /// A leading number stands close under its label and lets its note breathe; one that has no label more so.
  public static let leadLift: CGFloat = -2
  public static let countLift: CGFloat = -5
  public static let leadNote: CGFloat = 10
  public static let countNote: CGFloat = 20
  public static let nameNote: CGFloat = 1
  /// What a piece of work is stands close under the head of its card.
  public static let workLift: CGFloat = -6
  /// Between a word and the arrow behind it.
  public static let arrow: CGFloat = 6
  /// The knob of a slider has air of its own.
  public static let slider: CGFloat = -14
  /// Over the name of the first group of a table.
  public static let firstGroup: CGFloat = 14
  public static let sign: CGFloat = 5
  public static let read: CGFloat = 3
  public static let chip: CGFloat = Compat.isPhone ? 14 : 12
  public static let chipMarked: CGFloat = Compat.isPhone ? 10 : 9
  public static let empty: CGFloat = 3
  public static let emptyTitle: CGFloat = 5
  /// Around the chosen part of a segment.
  public static let segment: CGFloat = 3
  /// Before a tag, and inside it.
  public static let tag: CGFloat = 7
  /// Above and below a row, and a low one.
  public static let rowEdge: CGFloat = Compat.isPhone ? 5 : 3
  public static let rowEdgeSmall: CGFloat = 3
  /// A key stands nearer to its chart than a block to a block.
  public static let keyLift: CGFloat = 10
}

public enum KitSize {
  /// The first of two columns of a page on the Mac.
  public static let firstColumn: CGFloat = 520
  /// Lines and tables are not drawn out over a wide window.
  public static let oneColumn: CGFloat = 640
  /// Both columns and what lies between them.
  public static let pageWide: CGFloat = 860
  /// A page and the air around it, in a window that is large enough.
  public static let pageWidest: CGFloat = 1000
  public static let panelFirstColumn: CGFloat = 320

  public static let row: CGFloat = Compat.isPhone ? 52 : 44
  public static let rowSmall: CGFloat = 44
  public static let rowLead: CGFloat = 36
  public static let rowLeadLargest: CGFloat = 56
  public static let rowMark: CGFloat = 24
  public static let rowTime: CGFloat = 44
  /// A time that is said in words breaks into lines from here on.
  public static let timeMost: CGFloat = 72
  /// What stands beside a name is not made narrower than this.
  public static let besideLeast: CGFloat = 88
  public static let rowNumber: CGFloat = 16
  public static let tick: CGFloat = 24
  public static let tickLargest: CGFloat = 40
  public static let ring: CGFloat = 1.5
  public static let hollow: CGFloat = 10
  public static let spark = CGSize(width: 48, height: 22)
  public static let sparkLine: CGFloat = 1.5
  public static let meter: CGFloat = 6
  public static let meterSmall: CGFloat = 44
  public static let score: CGFloat = 22
  /// More than two screens of a phone. What is longer is laid out as it comes near the screen.
  public static let manyRows = 40
  /// A table that is no wider by its letters has room in the smallest window of the Mac.
  public static let tableSure: CGFloat = 400
  /// The room that the names of a table need beside its numbers.
  public static let tableName: CGFloat = 160
  public static let triangle = CGSize(width: 10, height: 9)

  public static let chartInCard: CGFloat = 88
  public static let chartLead: CGFloat = Compat.isPhone ? 156 : 300
  public static let chart: CGFloat = Compat.isPhone ? 128 : 170
  public static let chartNarrow: CGFloat = 150
  public static let axis: CGFloat = 40
  public static let axisBelow: CGFloat = 20
  /// How much of its line a figure of the axis needs, so that two do not touch.
  public static let labelLine: CGFloat = 0.95
  public static let axisAbove: CGFloat = 10
  /// The head of a chart in which one point is always read.
  public static let chartHead: CGFloat = 40
  /// A figure of an axis.
  public static let digit: CGFloat = 7
  public static let line: CGFloat = 2
  public static let lineQuiet: CGFloat = 2
  public static let bar: CGFloat = 22
  public static let barShare: CGFloat = 0.64
  public static let barCorner: CGFloat = 4
  public static let endDot: CGFloat = 7
  public static let readDot: CGFloat = 10
  public static let goalLine: CGFloat = 1.2
  public static let goalDash: [CGFloat] = [1, 5]
  public static let read: CGFloat = 38
  public static let keyDot: CGFloat = 8
  /// A piece of a line in the key, as long as its strokes need to be seen.
  public static let keyLine: CGFloat = 26
  /// The third line of a chart and those after it. A cap adds the width of the line to every stroke.
  public static let lineDash: [CGFloat] = [6, 5]
  public static let lineDots: [CGFloat] = [0.5, 5]
  public static let lineDashDot: [CGFloat] = [8, 5, 0.5, 5]
  public static let lineLong: [CGFloat] = [14, 5]
  /// The longest name at the end of a line, where a chart is not wide.
  public static let endName: CGFloat = 74

  public static let eventTime: CGFloat = 40
  public static let eventMark: CGFloat = 22
  public static let eventDone: CGFloat = 18
  public static let rail: CGFloat = 2
  public static let railDash: [CGFloat] = [0.1, 4]

  /// The width of a page on which so many days still stand side by side.
  public static let daysInRow = 10
  public static let day: CGFloat = 44
  public static let dayDisc: CGFloat = 36
  public static let dayDot: CGFloat = 5
  public static let cell: CGFloat = 38
  public static let cellInCard: CGFloat = 34
  public static let cellSmall: CGFloat = 20
  public static let today: CGFloat = 1.5
  public static let todayGap: CGFloat = 2.25
  /// The hours that a day shows at least, half a label above and below them.
  public static let dayFrom = 8
  public static let dayTo = 18
  public static let dayTop: CGFloat = 5
  public static let blockTop: CGFloat = 1.5
  public static let hour: CGFloat = Compat.isPhone ? 30 : 42
  public static let hourLabel: CGFloat = 38
  public static let hourLine: CGFloat = 46
  public static let block: CGFloat = 54
  /// What the words of a block need, and what they need in smaller letters.
  public static let blockLeast: CGFloat = 24
  public static let blockTight: CGFloat = 15
  /// Between a block and one that follows at once.
  public static let blockGap: CGFloat = 3
  /// A day with short events is drawn taller, up to this.
  public static let hourMost: CGFloat = 72
  public static let blockSmall: CGFloat = 32
  public static let blockLead: CGFloat = 3
  public static let now: CGFloat = 1.5
  public static let nowDot: CGFloat = 8

  public static let chip: CGFloat = Compat.isPhone ? 36 : 30
  public static let segment: CGFloat = Compat.isPhone ? 36 : 30
  public static let segmentWidest: CGFloat = 260
  public static let outline: CGFloat = 1
  public static let stripItem: CGFloat = 240
  public static let fieldFew: CGFloat = 64
  public static let track: CGFloat = 4
  public static let thumb: CGFloat = 28
  public static let stepSide: CGFloat = 40
  public static let stepNumber: CGFloat = 30
  public static let pillSmall: CGFloat = 32

  public static let handle: CGFloat = 36
  public static let divider: CGFloat = 2
  public static let caption: CGFloat = 24
  public static let picture: CGFloat = 200
  public static let pictureOne: CGFloat = 170
  public static let pictureLarge: CGFloat = 300
  public static let pictureInRow: CGFloat = 132
  public static let emptyAvatar: CGFloat = 44
  public static let waitingAvatar: CGFloat = 24
  public static let waitingChart: CGFloat = 96
  public static let waitingLabel = CGSize(width: 92, height: 13)
  public static let waitingLead = CGSize(width: 190, height: 34)
  public static let waitingNote = CGSize(width: 150, height: 13)
  public static let noteLine: CGFloat = 18
  public static let tag: CGFloat = 20
}

public enum KitCorner {
  public static let letters: CGFloat = 10
  public static let read: CGFloat = 10
  public static let cell: CGFloat = 10
  public static let cellSmall: CGFloat = 6
  public static let block: CGFloat = 12
  public static let blockSmall: CGFloat = 10
  public static let bar: CGFloat = 3
  public static let waiting: CGFloat = 7
  public static let note: CGFloat = 14
  public static let picture: CGFloat = 19
}

public enum KitFade {
  /// Bars that do not stand out where others do.
  public static let quietBar = 0.26
  public static let area = 0.2
}
