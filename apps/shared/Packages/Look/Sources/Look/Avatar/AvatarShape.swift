import SwiftUI

/// The sixteen bodies a bot can have. Each is drawn in a box of 100 by 100 and scaled to its place.
public enum AvatarShape: String, CaseIterable, Codable, Sendable {
  case egg, pebble, block, hex, spark, puff, drop, tent, bean, bloom, dome, gem, clover, capsule
  case petal, burst

  /// The side of the box that every number in this folder is measured in.
  static let box: CGFloat = 100
  static let middle = CGPoint(x: 50, y: 50)

  /// The point between the two eyes.
  var eyes: CGPoint {
    switch self {
    case .egg, .puff: CGPoint(x: 50, y: 54)
    case .pebble, .block: CGPoint(x: 50, y: 48)
    case .hex: CGPoint(x: 50, y: 49)
    case .drop: CGPoint(x: 50, y: 63)
    case .tent: CGPoint(x: 50, y: 60)
    case .bean: CGPoint(x: 55, y: 52)
    case .dome: CGPoint(x: 50, y: 51)
    case .capsule: CGPoint(x: 50, y: 40)
    case .spark, .bloom, .gem, .clover, .petal, .burst: Self.middle
    }
  }

  var eyeScale: CGFloat {
    switch self {
    case .spark: 0.92
    case .tent: 0.95
    case .gem: 0.88
    default: 1
    }
  }

  /// The degrees after which the shape looks the same. It turns like a gear by them; a shape without rocks.
  public var step: Double? {
    switch self {
    case .hex, .bloom: 60
    case .block, .spark, .gem, .clover: 90
    case .burst: 45
    default: nil
    }
  }

  /// The body in its box. Joined shapes are one path, so filling it never cuts a hole.
  public var path: Path { Self.paths[self] ?? Path() }

  private static let paths = Dictionary(uniqueKeysWithValues: allCases.map { ($0, $0.drawn) })

  private var drawn: Path {
    switch self {
    case .egg:
      Path { path in
        path.move(to: CGPoint(x: 50, y: 5))
        path.curve(73, 5, 89, 33, 89, 58)
        path.curve(89, 80, 72, 95, 50, 95)
        path.curve(28, 95, 11, 80, 11, 58)
        path.curve(11, 33, 27, 5, 50, 5)
        path.closeSubpath()
      }
    case .pebble: Path { $0.circle(50, 50, 45) }
    case .block: Path(roundedRect: CGRect(x: 8, y: 8, width: 84, height: 84), cornerRadius: 27)
    case .hex:
      .roundedPolygon(
        [(50, 3), (91, 26.5), (91, 73.5), (50, 97), (9, 73.5), (9, 26.5)], radius: 14)
    case .spark:
      .roundedPolygon(
        [(50, 0), (69, 31), (100, 50), (69, 69), (50, 100), (31, 69), (0, 50), (31, 31)],
        radius: 13)
    case .puff:
      Path { path in
        path.circle(30, 61, 23)
        path.circle(70, 61, 23)
        path.circle(50, 38, 25)
        path.addRoundedRect(
          in: CGRect(x: 30, y: 58, width: 40, height: 26), cornerSize: CGSize(width: 8, height: 8))
      }
    case .drop:
      Path { path in
        path.move(to: CGPoint(x: 50, y: 4))
        path.curve(58, 17, 86, 46, 86, 64)
        path.curve(86, 83, 70, 96, 50, 96)
        path.curve(30, 96, 14, 83, 14, 64)
        path.curve(14, 46, 42, 17, 50, 4)
        path.closeSubpath()
      }
    case .tent: .roundedPolygon([(50, -6), (106, 92), (-6, 92)], radius: 16)
    case .bean:
      Path { path in
        path.move(to: CGPoint(x: 34, y: 9))
        path.curve(54, 1, 84, 14, 89, 42)
        path.curve(94, 70, 77, 95, 51, 95)
        path.curve(29, 95, 9, 82, 11, 60)
        path.curve(12, 48, 23, 45, 24, 35)
        path.curve(25, 26, 23, 14, 34, 9)
        path.closeSubpath()
      }
    case .bloom: .ring(count: 6, ringRadius: 27, radius: 19, centre: 27)
    case .dome:
      Path { path in
        path.move(to: CGPoint(x: 8, y: 60))
        path.curve(8, 33, 27, 11, 50, 11)
        path.curve(73, 11, 92, 33, 92, 60)
        path.addLine(to: CGPoint(x: 92, y: 74))
        path.curve(92, 82, 86, 89, 78, 89)
        path.addLine(to: CGPoint(x: 22, y: 89))
        path.curve(14, 89, 8, 82, 8, 74)
        path.closeSubpath()
      }
    case .gem: .roundedPolygon([(50, 2), (96, 50), (50, 98), (4, 50)], radius: 18)
    case .clover:
      Path { path in
        for (x, y) in [(33, 33), (67, 33), (33, 67), (67, 67)] as [(CGFloat, CGFloat)] {
          path.circle(x, y, 25)
        }
        path.circle(50, 50, 24)
      }
    case .capsule: Path(roundedRect: CGRect(x: 21, y: 5, width: 58, height: 90), cornerRadius: 29)
    case .petal:
      Path { path in
        path.move(to: CGPoint(x: 50, y: 6))
        path.addLine(to: CGPoint(x: 78, y: 6))
        path.curve(87, 6, 94, 13, 94, 22)
        path.addLine(to: CGPoint(x: 94, y: 50))
        path.curve(94, 74, 74, 94, 50, 94)
        path.addLine(to: CGPoint(x: 22, y: 94))
        path.curve(13, 94, 6, 87, 6, 78)
        path.addLine(to: CGPoint(x: 6, y: 50))
        path.curve(6, 26, 26, 6, 50, 6)
        path.closeSubpath()
      }
    case .burst: .ring(count: 8, ringRadius: 33, radius: 15, centre: 35, turn: 22.5)
    }
  }
}

extension Path {
  fileprivate mutating func curve(
    _ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat, _ y2: CGFloat, _ x: CGFloat, _ y: CGFloat
  ) {
    addCurve(
      to: CGPoint(x: x, y: y), control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
  }

  mutating func circle(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) {
    addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
  }

  /// A polygon whose corners are arcs. A corner takes at most half of its shorter side.
  static func roundedPolygon(_ corners: [(CGFloat, CGFloat)], radius: CGFloat) -> Path {
    let points = corners.map { CGPoint(x: $0.0, y: $0.1) }
    func length(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }
    return Path { path in
      for index in points.indices {
        let corner = points[index]
        let before = points[(index + points.count - 1) % points.count]
        let after = points[(index + 1) % points.count]
        let (toBefore, toAfter) = (length(corner, before), length(corner, after))
        let dot =
          ((before.x - corner.x) * (after.x - corner.x)
            + (before.y - corner.y) * (after.y - corner.y)) / (toBefore * toAfter)
        let half = acos(min(1, max(-1, dot))) / 2
        let reach = min(radius / tan(half), toBefore / 2, toAfter / 2)
        let start = CGPoint(
          x: corner.x + (before.x - corner.x) * reach / toBefore,
          y: corner.y + (before.y - corner.y) * reach / toBefore)
        if index == 0 { path.move(to: start) } else { path.addLine(to: start) }
        path.addArc(tangent1End: corner, tangent2End: after, radius: reach * tan(half))
      }
      path.closeSubpath()
    }
  }

  /// A circle in the middle joined with circles that stand on a ring around it.
  static func ring(
    count: Int, ringRadius: CGFloat, radius: CGFloat, centre: CGFloat, turn: Double = 0,
    around middle: CGPoint = AvatarShape.middle
  ) -> Path {
    Path { path in
      path.circle(middle.x, middle.y, centre)
      for index in 0..<count {
        let angle = Angle.degrees(turn + 360 * Double(index) / Double(count)).radians
        path.circle(
          middle.x + ringRadius * cos(angle), middle.y + ringRadius * sin(angle), radius)
      }
    }
  }
}
