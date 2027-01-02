#if DEBUG
  /// A clock on which waiting takes a fraction of the time, so that a test with hundreds of reconnects ends soon.
  public struct QuickClock: Clock {
    private let real = ContinuousClock()
    private let times: Int

    public init(times: Int) { self.times = max(times, 1) }

    public var now: ContinuousClock.Instant { real.now }
    public var minimumResolution: Duration { real.minimumResolution }

    public func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
      let start = real.now
      try await real.sleep(
        until: start + start.duration(to: deadline) / times, tolerance: tolerance)
    }
  }
#endif
