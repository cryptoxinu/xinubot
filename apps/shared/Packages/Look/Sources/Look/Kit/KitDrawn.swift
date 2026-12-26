import SwiftUI
import XinuCompat

// What the kit draws with places in it: a board, a plan of a room, a tree, a map and a timer.

extension KitSpace {
  /// Between the mark of a lane and its things, above and below a lane, and between two things.
  public static var lane: CGFloat { Compat.grown(12) }
  public static var laneEdge: CGFloat { Compat.grown(10) }
  /// Brings lower things to the middle of the mark beside them.
  public static var laneTop: CGFloat { Compat.grown(2) }
  public static var token: CGFloat { Compat.grown(8) }
  public static var tokenEdge: CGFloat { Compat.grown(13) }
  public static var tokenEdgeMarked: CGFloat { Compat.grown(9) }
  public static var treeBox: CGFloat { Compat.grown(10) }
  public static var mapLabel: CGFloat { Compat.grown(9) }
  public static var timer: CGFloat { Compat.grown(14) }
  public static var planLabel: CGFloat { Compat.grown(9) }
}

extension KitSize {
  // MARK: Moving

  /// The outline of the place that a lifted thing has left.
  public static let ghost: CGFloat = 1.5
  public static let ghostDash: [CGFloat] = [4, 3]
  /// A lifted thing is turned a little, in degrees.
  public static let lifted: Double = -3
  /// The ring around the place where a lifted thing would land.
  public static let landing: CGFloat = 2

  // MARK: Board

  public static var laneMark: CGFloat { Compat.grown(40) }
  public static var token: CGFloat { Compat.grown(36) }

  // MARK: Plan

  /// How high a plan is for its width.
  public static let planShape: CGFloat = 0.845
  public static var planWidest: CGFloat { Compat.grown(520) }
  public static let wall: CGFloat = 2
  /// What is cleared for a door, a little more than the wall is thick.
  public static let doorway: CGFloat = 5
  public static let doorLine: CGFloat = 1.2
  public static let doorDash: [CGFloat] = [2, 4]
  public static var doorName: CGFloat { Compat.grown(12) }
  /// Half of a seat, as a share of the width of its plan.
  public static let seatShare: CGFloat = 0.068
  public static var seatMost: CGFloat { Compat.grown(30) }
  public static let seatDash: [CGFloat] = [3, 4]
  /// So much larger is a seat while it is lifted.
  public static var seatLift: CGFloat { Compat.grown(2) }
  public static var seatName: CGFloat { Compat.grown(18) }
  public static var plate: CGFloat { Compat.grown(7) }
  /// From the edge of a table to the middle of a plate.
  public static var plateEdge: CGFloat { Compat.grown(13) }
  public static var planLabel: CGFloat { Compat.grown(20) }
  /// What is built into a wall is this wide where nobody says how wide it is.
  public static let planLabelShare: CGFloat = 0.4

  // MARK: Tree

  public static var treeBox: CGFloat { Compat.grown(52) }
  public static var treeRow: CGFloat { Compat.grown(72.5) }
  public static var treeGap: CGFloat { Compat.grown(22) }
  public static var treeLeast: CGFloat { Compat.grown(98) }
  public static var treeMost: CGFloat { Compat.grown(200) }
  /// The boxes of a chain stand below each other, not wider than this.
  public static var chainMost: CGFloat { Compat.grown(420) }
  public static let treeLine: CGFloat = 1.5
  public static var treeRound: CGFloat { Compat.grown(18) }

  // MARK: Map

  public static var mapInCard: CGFloat { Compat.grown(132) }
  public static var map: CGFloat { Compat.grown(Compat.isPhone ? 176 : 190) }
  /// The room that the names need around the outermost stops.
  public static var mapEdge: CGSize {
    CGSize(width: Compat.grown(44), height: Compat.grown(34))
  }
  public static let mapGrid: CGFloat = 1
  public static let route: CGFloat = 4
  public static let routeCasing: CGFloat = 7.5
  public static var stop: CGFloat { Compat.grown(13) }
  public static var stopNow: CGFloat { Compat.grown(16) }
  public static let stopRim: CGFloat = 2
  public static var stopHalo: CGFloat { Compat.grown(30) }
  public static var mapLabel: CGFloat { Compat.grown(24) }
  public static var mapLabelMost: CGFloat { Compat.grown(150) }
  /// About as wide as one letter of a label. A little too much, so that two labels never touch.
  public static var mapLetter: CGFloat { Compat.grown(7) }

  // MARK: Timer

  public static var timerRing: CGFloat { Compat.grown(47) }
  public static var timerLine: CGFloat { Compat.grown(5) }
}

extension KitCorner {
  public static var laneMark: CGFloat { Compat.grown(11) }
  public static var room: CGFloat { Compat.grown(24) }
  public static var table: CGFloat { Compat.grown(26) }
  public static var planLabel: CGFloat { Compat.grown(7) }
  public static var treeBox: CGFloat { Compat.grown(12) }
  public static var treeLine: CGFloat { Compat.grown(6) }
}

extension KitFade {
  public static let halo = 0.25
}

extension KitLetters {
  /// One line of a box of a tree, and the line of who won.
  public static var treeText: KitLetters { make(.footnote, (14, 20)) { $0.monospacedDigit() } }
  public static var treeStrong: KitLetters {
    make(.footnote, (14, 20)) { $0.semibold.monospacedDigit() }
  }
}

extension KitSymbol {
  public static var timer: Font { Compat.letters(.callout, phone: 15, mac: 15).semibold }
}

/// The ground of a map that is only sketched.
public enum KitGround {
  public static let land = Compat.colour(light: 0xF1EFE9, dark: 0x23262B)
  public static let street = Compat.colour(light: 0xE4E0D7, dark: 0x2D3137)
}

extension BotTint {
  /// A seat of a plan, solid so that no line shines through. Ink reads on it.
  public var seat: Color {
    Compat.colour(light: seatMix(isDark: false).rgb, dark: seatMix(isDark: true).rgb)
  }

  /// The mark of a lane: the first in the full colour, the next two weaker, all others without it.
  public func lane(_ place: Int) -> Color {
    switch place {
    case 0: full
    case 1: part(Self.lanes[0])
    case 2: part(Self.lanes[1])
    default: Tint.fillSoft
    }
  }

  /// Letters on the mark of a lane.
  public func onLane(_ place: Int) -> Color { place == 0 ? wordsOnFull : Tint.ink }
}
