import Foundation

/// How long to wait before the next try. Each wait is longer than the one before, up to the last, so that a server that
/// is half broken does not empty the battery of a phone. Only what got something through, or held as long as the longest
/// wait, begins them again: a connection that was live and broke at once counts as another failed try.
struct Pauses {
  static let connecting = Pauses([
    .milliseconds(500), .seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(15),
  ])
  /// For the line of the notices. Nobody waits before it, and an idle app sets no shorter timer for long.
  static let listening = Pauses([
    .seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(15), .seconds(30),
  ])
  /// For a Mac that helps and that nobody looks at.
  static let helping = Pauses([
    .seconds(1), .seconds(2), .seconds(5), .seconds(15), .seconds(30), .seconds(60),
  ])
  /// For what the daemon refused for now.
  static let refused = Pauses([.seconds(5), .seconds(15)])

  let steps: [Duration]
  private var tries = 0

  init(_ steps: [Duration]) { self.steps = steps }

  mutating func next() -> Duration {
    defer { tries += 1 }
    return steps[min(tries, steps.count - 1)]
  }

  mutating func reset() { tries = 0 }

  var longest: Duration { steps.last! }
  var isFirst: Bool { tries == 0 }
}

extension Clock where Duration == Swift.Duration {
  /// How much time has gone by on this clock since now.
  func stopwatch() -> @Sendable () -> Duration {
    let start = now
    return { start.duration(to: now) }
  }
}
