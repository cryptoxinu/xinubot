import XinuProtocol

/// The time of the daemon, as the pings of its stream tell it. It runs on by itself in between, also while this device
/// sleeps, and goes by no clock that somebody can set: a time that this app sends is held against the daemon's own.
struct DaemonClock: Sendable {
  private let start = ContinuousClock.now
  /// The daemon's time at `start`, in milliseconds.
  private var atStart: Int64?
  private var isNewLink = true

  /// What the daemon says on the next link replaces what it said before: its clock may have been put right.
  mutating func begins() { isNewLink = true }

  /// The daemon said this time, and it took a while to get here. The word that was the quickest is the nearest one.
  mutating func heard(_ time: Millis, now: ContinuousClock.Instant = .now) {
    let found = Int64(time) - elapsed(until: now)
    atStart = isNewLink ? found : max(atStart ?? found, found)
    isNewLink = false
  }

  /// Nil before the first ping. Of two moments the later one never has the earlier time on one link.
  func time(at moment: ContinuousClock.Instant) -> Millis? {
    atStart.map { Millis($0 + elapsed(until: moment)) }
  }

  private func elapsed(until moment: ContinuousClock.Instant) -> Int64 {
    let (seconds, fraction) = start.duration(to: moment).components
    return seconds * 1000 + fraction / 1_000_000_000_000_000
  }
}

/// The times that go with a request which is good for a moment only, counted from the tap.
struct TapTimes: Sendable {
  let tapped: ContinuousClock.Instant
  /// The name of each field, and how long after the tap its time is.
  let fields: [String: Duration]
}
