import Foundation

/// How an avatar stands at one moment: a pure function of its state, the step of its shape and the time since the
/// state began. Lengths are in the box of 100, turns in degrees.
public struct Pose: Equatable, Sendable {
  /// The whole avatar.
  var lift = 0.0
  var width = 1.0
  var height = 1.0
  /// The body alone.
  var turn = 0.0
  var growth = 1.0
  /// The pair of eyes.
  var eyeX = 0.0
  var eyeY = 0.0
  var eyeHeight = 1.0
  /// How far each eye is open, along its own slant.
  var lid = 1.0
  /// Around the owner's picture, which has neither a shape nor eyes: how strong the ring is, how many degrees are open
  /// in each quarter of it, and the dot that asks for the owner.
  var ring = 0.0
  var gap = 0.0
  var dot = 0.0

  /// The pose where nothing moves: in a widget, in a list, with less movement asked for.
  public static func still(_ state: AvatarState) -> Pose {
    var pose = Pose()
    switch state {
    case .idle: break
    case .heard: (pose.eyeY, pose.eyeHeight, pose.ring) = (-2, 1.12, 0.6)
    case .working:
      (pose.turn, pose.eyeY, pose.eyeHeight) = (rocking, 5, 0.8)
      (pose.ring, pose.gap) = (1, 26)
    case .waiting: (pose.eyeX, pose.eyeY, pose.ring, pose.gap) = (5, -4, 1, 66)
    case .needs:
      (pose.turn, pose.eyeX, pose.eyeY, pose.eyeHeight) = (-8, 1, -5, 1.15)
      (pose.ring, pose.dot) = (1, 1)
    case .done: (pose.eyeY, pose.lid, pose.ring) = (-2, 0.4, 1)
    case .asleep: (pose.eyeY, pose.lid) = (3, 0.14)
    }
    return pose
  }

  private static let rocking = 9.0

  /// Every state starts in its still pose, so that a change never jumps.
  public static func at(_ state: AvatarState, step: Double?, time: Double) -> Pose {
    var pose = still(state)
    guard time > 0 else { return pose }
    switch state {
    case .idle:
      let breath = Double.pi * time / 4.2
      pose.turn = 2 * sin(breath)
      pose.growth = 1 + 0.0175 * (1 - cos(breath))
      let look = Curve.quick
      pose.eyeX = keys(
        time, 7, [(0, 0), (0.36, 0), (0.41, 3.5), (0.56, 3.5), (0.61, -3), (0.8, -3), (0.85, 0)],
        look)
      pose.eyeY = keys(time, 7, [(0, 0), (0.36, 0), (0.41, -1), (0.56, -1), (0.61, 0)], look)
      pose.lid = blink(time, 5.2)
    case .heard:
      let curve = Curve.quick
      pose.lift = keys(time, 2.4, [(0, 0), (0.64, 0), (0.74, 5), (0.86, -3), (1, 0)], curve)
      pose.width = keys(time, 2.4, [(0, 1), (0.64, 1), (0.74, 1.05), (0.86, 0.98), (1, 1)], curve)
      pose.height = keys(time, 2.4, [(0, 1), (0.64, 1), (0.74, 0.95), (0.86, 1.02), (1, 1)], curve)
    case .working:
      if let step {
        let (turns, part) = cycle(time, 1.15)
        // The turns pile up instead of starting again: the shape looks the same, and a change of state sees one angle.
        pose.turn =
          rocking + step * turns.truncatingRemainder(dividingBy: 360 / step)
          + step * Curve.gear(max(0, part - 0.22) / 0.78)
      } else {
        pose.turn = rocking * cos(Double.pi * time / 0.85)
      }
      pose.eyeX = 4 * sin(Double.pi * time / 1.7)
    case .waiting:
      pose.turn = 3 * sin(Double.pi * time / 3.2)
      pose.lid = blink(time, 3.4)
    case .needs:
      pose.lift = keys(
        time, 2.4, [(0, 0), (0.52, 0), (0.64, -10), (0.74, 0), (0.83, -4), (0.92, 0)],
        Curve.quick)
    case .done:
      let size = once(time, [(0, 1), (0.12, 1.14), (0.36, 0.96), (0.6, 1)], Curve.quick)
      (pose.width, pose.height) = (size, size)
    case .asleep: break
    }
    return pose
  }

  /// On its way from one pose to the next, with `part` from 0 to 1.
  func towards(_ other: Pose, _ part: Double) -> Pose {
    guard part < 1 else { return other }
    let part = Curve.quick(max(0, part))
    func mix(_ value: KeyPath<Pose, Double>) -> Double {
      self[keyPath: value] + (other[keyPath: value] - self[keyPath: value]) * part
    }
    return Pose(
      lift: mix(\.lift), width: mix(\.width), height: mix(\.height), turn: mix(\.turn),
      growth: mix(\.growth), eyeX: mix(\.eyeX), eyeY: mix(\.eyeY), eyeHeight: mix(\.eyeHeight),
      lid: mix(\.lid), ring: mix(\.ring), gap: mix(\.gap), dot: mix(\.dot))
  }

  /// The same angle without whole steps, which nobody can see.
  func settled(step: Double?) -> Pose {
    var pose = self
    if let step {
      pose.turn = turn.truncatingRemainder(dividingBy: step)
      if pose.turn > step / 2 { pose.turn -= step }
    }
    return pose
  }

  private static func cycle(_ time: Double, _ length: Double) -> (count: Double, part: Double) {
    let count = (time / length).rounded(.down)
    return (count, time / length - count)
  }

  private static func blink(_ time: Double, _ length: Double) -> Double {
    keys(time, length, [(0, 1), (0.93, 1), (0.965, 0.12), (1, 1)]) { $0 }
  }

  private static func keys(
    _ time: Double, _ length: Double, _ keys: [(at: Double, value: Double)],
    _ curve: (Double) -> Double
  ) -> Double {
    once(cycle(time, length).part, keys, curve)
  }

  /// The value between two marks, or that of the last one after all of them.
  private static func once(
    _ time: Double, _ keys: [(at: Double, value: Double)], _ curve: (Double) -> Double
  ) -> Double {
    guard let next = keys.firstIndex(where: { $0.at > time }), next > 0 else {
      return keys.last?.value ?? 0
    }
    let (from, to) = (keys[next - 1], keys[next])
    return from.value + (to.value - from.value) * curve((time - from.at) / (to.at - from.at))
  }
}

/// Curves with the numbers of the style sheets, for what is worked out frame by frame.
enum Curve {
  static func quick(_ x: Double) -> Double { bezier(x, 0.2, 0, 0, 1) }
  static func gear(_ x: Double) -> Double { bezier(x, 0.7, 0, 0.3, 1) }

  private static func bezier(
    _ x: Double, _ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double
  ) -> Double {
    guard x > 0 else { return 0 }
    guard x < 1 else { return 1 }
    func value(_ t: Double, _ a: Double, _ b: Double) -> Double {
      let u = 1 - t
      return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t
    }
    // Halving finds the place on the curve to a thousandth of the way in twelve steps.
    var (low, high) = (0.0, 1.0)
    for _ in 0..<12 {
      let middle = (low + high) / 2
      if value(middle, x1, x2) < x { low = middle } else { high = middle }
    }
    return value((low + high) / 2, y1, y2)
  }
}
