import CoreGraphics
import Foundation
import Look
import XinuProtocol

extension Stop {
  /// Where it is on the round world laid flat, from 0 to 1 in both ways and as the maps of the system count it.
  var spot: CGPoint? {
    guard let lat, let lon, lat.isFinite, lon.isFinite else { return nil }
    // Beyond this no map that is laid flat goes.
    let slope = sin(min(max(lat, -85), 85) * .pi / 180)
    return CGPoint(x: (lon + 180) / 360, y: 0.5 - log((1 + slope) / (1 - slope)) / (4 * .pi))
  }
}

/// Which part of the world a map shows, and where its stops, their names and the way between them stand on it.
struct MapPlan {
  /// The name of a stop, on one side of it.
  struct Label: Equatable {
    enum Side { case left, below, above, right }

    let frame: CGRect
    let side: Side
  }
  struct Mark {
    /// Which stop of the block it is.
    let stop: Int
    let point: CGPoint
    /// Nil where the name has no room.
    let label: Label?
  }

  let marks: [Mark]
  let route: [CGPoint]
  /// The part of the world that is seen, from 0 to 1.
  let world: CGRect

  /// How near a map goes: about 400 metres from side to side.
  private static let nearest: CGFloat = 1e-5
  private static let steps = 16

  init(_ block: MapBlock, in size: CGSize) {
    let spots = Self.together(block.stops)
    let (xs, ys) = (spots.map(\.point.x), spots.map(\.point.y))
    let (left, right) = (xs.min() ?? 0, xs.max() ?? 0)
    let (top, bottom) = (ys.min() ?? 0, ys.max() ?? 0)
    // In a very small place the names give way and not the stops.
    let room = CGSize(
      width: max(size.width - KitSize.mapEdge.width * 2, size.width / 2),
      height: max(size.height - KitSize.mapEdge.height * 2, size.height / 3))
    let seen = max(
      (right - left) / max(room.width, 1), (bottom - top) / max(room.height, 1),
      Self.nearest / max(size.width, 1))
    let middle = CGPoint(x: (left + right) / 2, y: (top + bottom) / 2)
    let world = CGRect(
      x: middle.x - size.width * seen / 2, y: middle.y - size.height * seen / 2,
      width: size.width * seen, height: size.height * seen)
    self.world = world
    let points = spots.map {
      CGPoint(x: ($0.point.x - world.minX) / seen, y: ($0.point.y - world.minY) / seen)
    }
    route = block.route == true ? Self.softened(points) : []
    let names = Self.labels(
      Swift.zip(spots, points).map { spot, point in (block.stops[spot.stop], point) }, route,
      in: size)
    marks = spots.indices.map {
      Mark(stop: spots[$0].stop, point: points[$0], label: names[$0])
    }
  }

  /// Stops on both sides of the line where the days change stand beside each other.
  private static func together(_ stops: [Stop]) -> [(stop: Int, point: CGPoint)] {
    let spots = stops.enumerated().compactMap { place, stop in
      stop.spot.map { (stop: place, point: $0) }
    }
    let xs = spots.map(\.point.x)
    guard let least = xs.min(), let most = xs.max(), most - least > 0.5 else { return spots }
    return spots.map { spot in
      let x = spot.point.x < 0.5 ? spot.point.x + 1 : spot.point.x
      return (stop: spot.stop, point: CGPoint(x: x, y: spot.point.y))
    }
  }

  /// A soft line through all points. It never turns back on itself, however unequal the ways are.
  static func softened(_ points: [CGPoint]) -> [CGPoint] {
    guard points.count > 2 else { return points }
    /// Where the line goes in a point: from the one before to the one after, no further than the shorter way.
    func way(_ at: Int) -> CGPoint {
      let (before, after) = (points[max(at - 1, 0)], points[min(at + 1, points.count - 1)])
      let whole = CGPoint(x: (after.x - before.x) / 2, y: (after.y - before.y) / 2)
      let most = min(
        at == 0 ? .infinity : hypot(points[at].x - before.x, points[at].y - before.y),
        at == points.count - 1 ? .infinity : hypot(after.x - points[at].x, after.y - points[at].y))
      let length = hypot(whole.x, whole.y)
      let share = length > most ? most / length : 1
      return CGPoint(x: whole.x * share, y: whole.y * share)
    }
    var line = [points[0]]
    for at in 0..<points.count - 1 {
      let (from, to, out, into) = (points[at], points[at + 1], way(at), way(at + 1))
      for step in 1...steps {
        let t = CGFloat(step) / CGFloat(steps)
        let (t2, t3) = (t * t, t * t * t)
        let (a, b) = (2 * t3 - 3 * t2 + 1, t3 - 2 * t2 + t)
        let (c, d) = (3 * t2 - 2 * t3, t3 - t2)
        line.append(
          CGPoint(
            x: a * from.x + b * out.x + c * to.x + d * into.x,
            y: a * from.y + b * out.y + c * to.y + d * into.y))
      }
    }
    return line
  }

  /// The system fetches the ground for the places that are shown. Those of a stranger go nowhere before a tap.
  static func fetchesUnasked(_ view: KitView) -> Bool {
    !(view.fixed ?? []).contains { $0.kind == .untrusted }
  }

  /// How large the disc of a stop is.
  static func side(_ stop: Stop) -> CGFloat {
    stop.state == .now ? KitSize.stopNow : KitSize.stop
  }

  /// The names that have room, beside, below or above their stops. Where things are now is named first.
  private static func labels(
    _ stops: [(stop: Stop, point: CGPoint)], _ route: [CGPoint], in size: CGSize
  ) -> [Label?] {
    let inside = CGRect(origin: .zero, size: size).insetBy(dx: Space.xs, dy: Space.xs)
    let discs = stops.map { stop, point in
      let half = side(stop) / 2 + KitSize.stopRim
      return CGRect(x: point.x - half, y: point.y - half, width: half * 2, height: half * 2)
    }
    var labels = [Label?](repeating: nil, count: stops.count)
    let isNow = { (at: Int) in stops[at].stop.state == .now }
    let order = stops.indices.filter(isNow) + stops.indices.filter { !isNow($0) }
    for at in order {
      let name = stops[at].stop.title
      guard !name.isEmpty else { continue }
      let letters = CGFloat(name.count) * KitSize.mapLetter
      let room = CGSize(
        width: min(letters + KitSpace.mapLabel * 2, KitSize.mapLabelMost), height: KitSize.mapLabel)
      let tries = sides(of: discs[at], room).filter { label in
        let frame = label.frame
        return inside.contains(frame)
          && !labels.contains { $0?.frame.intersects(frame) == true }
          && !discs.enumerated().contains { $0.offset != at && $0.element.intersects(frame) }
      }
      // Not on the way, as long as there is another side.
      let clear = tries.first { label in
        !route.contains { label.frame.insetBy(dx: -KitSize.route, dy: -KitSize.route).contains($0) }
      }
      labels[at] = clear ?? tries.first
    }
    return labels
  }

  private static func sides(of disc: CGRect, _ size: CGSize) -> [Label] {
    let gap = Space.xs
    let (x, y) = (disc.midX - size.width / 2, disc.midY - size.height / 2)
    let corners: [(Label.Side, CGPoint)] = [
      (.left, CGPoint(x: disc.minX - gap - size.width, y: y)),
      (.below, CGPoint(x: x, y: disc.maxY + gap)),
      (.above, CGPoint(x: x, y: disc.minY - gap - size.height)),
      (.right, CGPoint(x: disc.maxX + gap, y: y)),
    ]
    return corners.map { side, corner in
      Label(frame: CGRect(origin: corner, size: size), side: side)
    }
  }
}
