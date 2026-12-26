import Foundation
import Testing
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// Waits for something another task brings about, at most five seconds.
@MainActor
func eventually(
  _ what: Comment, _ location: SourceLocation = #_sourceLocation, _ holds: () -> Bool
) async throws {
  for _ in 0..<2500 {
    if holds() { return }
    try await Task.sleep(for: .milliseconds(2))
  }
  Issue.record(what, sourceLocation: location)
}

/// Its waits end when a test says so.
final class HeldClock: Clock, @unchecked Sendable {
  private let base = ContinuousClock()
  private let lock = NSLock()
  private var waiting: [(id: UUID, time: Duration, go: CheckedContinuation<Void, any Error>)] = []

  var now: ContinuousClock.Instant { base.now }
  var minimumResolution: Duration { base.minimumResolution }
  var waits: [Duration] { lock.withLock { waiting.map { $0.time.rounded } } }

  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    let id = UUID()
    let time = base.now.duration(to: deadline)
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { go in
        lock.withLock { waiting.append((id, time, go)) }
        if Task.isCancelled { end(CancellationError()) { $0.id == id } }
      }
    } onCancel: {
      end(CancellationError()) { $0.id == id }
    }
  }

  /// Ends every wait of this length.
  func pass(_ time: Duration) { end(nil) { $0.time.rounded == time } }

  private func end(
    _ error: (any Error)?,
    _ matches: ((id: UUID, time: Duration, go: CheckedContinuation<Void, any Error>)) -> Bool
  ) {
    let ended = lock.withLock {
      let ended = waiting.filter(matches)
      waiting.removeAll(where: matches)
      return ended
    }
    for wait in ended {
      if let error { wait.go.resume(throwing: error) } else { wait.go.resume() }
    }
  }
}

extension Duration {
  fileprivate var rounded: Duration {
    .seconds(Int((Double(components.seconds) + Double(components.attoseconds) / 1e18).rounded()))
  }
}

/// What the house of the server says in the moments that matter, as its own test writes it down.
struct Story: Decodable {
  struct Word: Decodable {
    let at: Millis
    let now: HouseNow?
    let answer: HouseActAnswer?
    let read: HouseReadAnswer?
    /// The whole house as it is read then.
    let view: HouseView?
  }
  let view: HouseView
  let words: [Word]

  static var fixtures: URL {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    return root.appending(path: "proto/fixtures")
  }

  static func named(_ name: String) throws -> Story {
    let data = try Data(contentsOf: fixtures.appending(path: "house.json"))
    return try #require(try JSONDecoder().decode([String: Story].self, from: data)[name])
  }
}

let greenwich: Calendar = {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = .gmt
  calendar.locale = Locale(identifier: "en_GB")
  return calendar
}()

let evening = HouseTime(
  now: SampleHouse.now, calendar: greenwich)

/// The time of day in a test.
final class Watch {
  var now = SampleHouse.now
}

/// A house that is followed for the length of a test.
@MainActor
final class Followed {
  let host: StandInHouse
  let clock = HeldClock()
  let model: RoomsModel
  let watch: Watch
  private var following: Task<Void, Never>?

  convenience init(_ house: SampleHouse, link: LinkState = .live) {
    self.init(house.view, link: link)
  }

  init(_ view: HouseView, link: LinkState = .live) {
    host = StandInHouse(view)
    host.link = link
    let watch = Watch()
    self.watch = watch
    model = RoomsModel(
      host: host, clock: clock, calendar: greenwich, now: { watch.now })
  }

  func start() async throws {
    following = Task { [model] in await model.follow() }
    if host.link.isLive { try await eventually("the house was read") { !model.isOld } }
  }

  func look(_ name: String) -> TileLook {
    let part = model.view!.parts.first { $0.name == name }!
    return model.look(of: part)
  }

  func id(_ name: String) -> PartId { host.view.parts.first { $0.name == name }!.id }
  func stop() { following?.cancel() }
  deinit { following?.cancel() }
}
