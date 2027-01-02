import CoreGraphics
import Foundation
import Look
import XinuProtocol

/// Where the shapes of a plan stand. A bot counts from 0 to 100 in both ways; how large all of it is, code decides.
struct DrawingPlan {
  struct Table {
    let frame: CGRect
    /// In degrees around its middle.
    let turn: Double
    let title: String?
  }
  struct Door {
    let from: CGPoint
    /// Where it hangs.
    let hinge: CGPoint
    /// The end of the open leaf, inside the room.
    let leaf: CGPoint
    let title: String?

    var way: CGPoint { CGPoint(x: from.x - hinge.x, y: from.y - hinge.y) }
    /// Beside the open leaf, away from the doorway.
    var name: CGPoint {
      let length = max(hypot(way.x, way.y), 1)
      return CGPoint(
        x: (hinge.x + leaf.x) / 2 - way.x / length * KitSize.doorName,
        y: (hinge.y + leaf.y) / 2 - way.y / length * KitSize.doorName)
    }
    /// The name runs along the leaf.
    var isUpright: Bool { abs(leaf.y - hinge.y) > abs(leaf.x - hinge.x) }
  }
  struct Label {
    let centre: CGPoint
    let title: String
    let width: CGFloat
  }
  struct Seat {
    let centre: CGPoint
    let title: String?
    let isPick: Bool
    let isOwn: Bool
    let isNameAbove: Bool
    let nameWidth: CGFloat
  }

  let size: CGSize
  let radius: CGFloat
  var rooms: [CGRect] = []
  var walls: [(from: CGPoint, to: CGPoint)] = []
  var doors: [Door] = []
  var tables: [Table] = []
  var plates: [CGPoint] = []
  var labels: [Label] = []
  /// In the order of the shapes, as the order in the state counts them.
  var seats: [Seat] = []

  /// Half of the smallest seat that can be touched.
  static let least = Size.target / 2
  /// A plan is never made larger than this for the sake of its seats.
  static let mostLarger: CGFloat = 4

  init(_ shapes: [DrawingShape], width offered: CGFloat) {
    let seated = shapes.filter { $0.kind == .seat }
    let base = CGSize(width: offered, height: offered * KitSize.planShape)
    // Two seats never touch. Where they would be too small to be touched themselves, the plan is wider than its place
    // and moves sideways.
    let near = Self.nearest(seated.map { Self.point($0.x, $0.y, base) })
    let wanted = min(offered * KitSize.seatShare, KitSize.seatMost)
    let room = near.map { ($0 - KitSpace.laneTop) / 2 } ?? wanted
    let larger = min(max(Self.least / max(room, 0.1), 1), Self.mostLarger)
    let size = CGSize(width: base.width * larger, height: base.height * larger)
    self.size = size
    radius = max(min(wanted, room * larger), Self.least)
    for shape in shapes { add(shape, shapes) }
    placeSeats(seated)
  }

  /// Between the two seats that are nearest to each other. Two on one spot say nothing about the rest.
  private static func nearest(_ points: [CGPoint]) -> CGFloat? {
    var least: CGFloat?
    for (place, one) in points.enumerated() {
      for other in points.dropFirst(place + 1) {
        let away = hypot(one.x - other.x, one.y - other.y)
        if away > 1, away < least ?? .infinity { least = away }
      }
    }
    return least
  }

  private static func point(_ x: Double, _ y: Double, _ size: CGSize) -> CGPoint {
    CGPoint(x: size.width * x / 100, y: size.height * y / 100)
  }

  private func point(_ x: Double, _ y: Double) -> CGPoint {
    Self.point(min(max(x, 0), 100), min(max(y, 0), 100), size)
  }

  /// `usual`: how large a shape is that does not say it.
  private func frame(_ shape: DrawingShape, usual: (w: Double, h: Double)) -> CGRect {
    let from = point(shape.x, shape.y)
    let to = point(shape.x + (shape.w ?? usual.w), shape.y + (shape.h ?? usual.h))
    return CGRect(
      x: from.x, y: from.y, width: max(to.x - from.x, 1), height: max(to.y - from.y, 1))
  }

  /// Along a wall: to its other end, or as far as it is wide.
  private func end(of shape: DrawingShape, usual: Double) -> CGPoint {
    if shape.x2 != nil || shape.y2 != nil {
      return point(shape.x2 ?? shape.x, shape.y2 ?? shape.y)
    }
    if let h = shape.h, shape.w == nil { return point(shape.x, shape.y + h) }
    return point(shape.x + (shape.w ?? usual), shape.y)
  }

  private mutating func add(_ shape: DrawingShape, _ all: [DrawingShape]) {
    switch shape.kind {
    case .room:
      // The line lies inside of the plan.
      let frame = frame(shape, usual: (100, 100))
      rooms.append(frame.insetBy(dx: KitSize.wall / 2, dy: KitSize.wall / 2))
      if let title = shape.title {
        let middle = CGPoint(x: frame.midX, y: frame.minY + KitSize.planLabel)
        labels.append(Label(centre: middle, title: title, width: 0))
      }
    case .wall: walls.append((point(shape.x, shape.y), end(of: shape, usual: 20)))
    case .door: doors.append(door(shape))
    case .table:
      let frame = frame(shape, usual: (30, 20))
      tables.append(Table(frame: frame, turn: shape.turn ?? 0, title: shape.title))
    case .plate: plates.append(point(shape.x, shape.y))
    case .label: if let label = label(shape, all) { labels.append(label) }
    case .seat, .unknown: break
    }
  }

  private func door(_ shape: DrawingShape) -> Door {
    let (from, hinge) = (point(shape.x, shape.y), end(of: shape, usual: 14))
    let way = CGPoint(x: from.x - hinge.x, y: from.y - hinge.y)
    // It opens into the room: to the side on which the middle of the plan is.
    let middle = CGPoint(x: size.width / 2 - hinge.x, y: size.height / 2 - hinge.y)
    let side: CGFloat = middle.x * -way.y + middle.y * way.x < 0 ? -1 : 1
    let leaf = CGPoint(x: hinge.x - way.y * side, y: hinge.y + way.x * side)
    return Door(from: from, hinge: hinge, leaf: leaf, title: shape.title)
  }

  private func label(_ shape: DrawingShape, _ all: [DrawingShape]) -> Label? {
    guard let title = shape.title, !title.isEmpty else { return nil }
    let centre = point(shape.x, shape.y)
    if let w = shape.w { return Label(centre: centre, title: title, width: size.width * w / 100) }
    // A kitchen or a stage is a part of the wall it stands at. Two at one wall share the room.
    let edge = 8.0
    guard shape.y <= edge || shape.y >= 100 - edge else {
      return Label(centre: centre, title: title, width: 0)
    }
    let beside = all.count { $0.kind == .label && abs($0.y - shape.y) <= edge }
    let width = size.width * KitSize.planLabelShare / CGFloat(max(beside, 1))
    return Label(centre: centre, title: title, width: width)
  }

  private mutating func placeSeats(_ seated: [DrawingShape]) {
    let centres = seated.map { point($0.x, $0.y) }
    let hasPlates = !plates.isEmpty
    for (place, shape) in seated.enumerated() {
      let centre = centres[place]
      let table = tables.min { Self.away(centre, $0.frame) < Self.away(centre, $1.frame) }
      let beside = centres.enumerated().filter { $0.offset != place }.compactMap { other in
        abs(other.element.y - centre.y) < radius * 2 ? abs(other.element.x - centre.x) : nil
      }.filter { $0 > 1 }.min()
      seats.append(
        Seat(
          centre: centre, title: shape.title.flatMap { $0.isEmpty ? nil : $0 },
          isPick: shape.pick == true,
          isOwn: shape.id == "you" || shape.title == KitWords.you,
          // Away from the table, so that no name lies on a plate.
          isNameAbove: table.map { centre.y < $0.frame.minY } ?? false,
          nameWidth: max(min(beside ?? .infinity, radius * 4), radius * 2)))
      if !hasPlates, let table, Self.away(centre, table.frame) < radius * 3 {
        plates.append(Self.plate(for: centre, on: table))
      }
    }
  }

  private static func away(_ point: CGPoint, _ frame: CGRect) -> CGFloat {
    hypot(
      max(frame.minX - point.x, point.x - frame.maxX, 0),
      max(frame.minY - point.y, point.y - frame.maxY, 0))
  }

  /// The place on the table that is nearest to a seat.
  private static func plate(for seat: CGPoint, on table: Table) -> CGPoint {
    let middle = CGPoint(x: table.frame.midX, y: table.frame.midY)
    let own = turned(seat, around: middle, by: -table.turn)
    let edge = KitSize.plateEdge
    let (w, h) = (max(table.frame.width / 2 - edge, 0), max(table.frame.height / 2 - edge, 0))
    let near = CGPoint(
      x: min(max(own.x, middle.x - w), middle.x + w),
      y: min(max(own.y, middle.y - h), middle.y + h))
    return turned(near, around: middle, by: table.turn)
  }

  private static func turned(_ point: CGPoint, around middle: CGPoint, by degrees: Double)
    -> CGPoint
  {
    let turn = degrees * .pi / 180
    let (x, y) = (point.x - middle.x, point.y - middle.y)
    return CGPoint(
      x: middle.x + x * cos(turn) - y * sin(turn), y: middle.y + x * sin(turn) + y * cos(turn))
  }

  /// The seat over which one is let go, other than itself.
  func landing(of seat: Int, moved way: CGSize) -> Int? {
    guard seats.indices.contains(seat) else { return nil }
    let point = CGPoint(x: seats[seat].centre.x + way.width, y: seats[seat].centre.y + way.height)
    let away = seats.map { hypot($0.centre.x - point.x, $0.centre.y - point.y) }
    guard let nearest = away.indices.min(by: { away[$0] < away[$1] }), nearest != seat,
      away[nearest] < radius * 1.6
    else { return nil }
    return nearest
  }

  /// Those nearest to a seat, for the ways to move it without a finger.
  func neighbours(of seat: Int, most: Int) -> [Int] {
    let from = seats[seat].centre
    func away(_ other: Int) -> CGFloat {
      hypot(seats[other].centre.x - from.x, seats[other].centre.y - from.y)
    }
    return Array(
      seats.indices.filter { $0 != seat }.sorted { away($0) < away($1) }.prefix(most))
  }
}
