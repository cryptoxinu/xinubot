import Synchronization
import Testing

@testable import XinuSync

/// Whose turn it is when many files wait (FP-14).
@Suite struct TurnsTests {
  /// Holds its turn until it is told to end.
  private struct Holder {
    let task: Task<Void, any Error>
    let end: AsyncStream<Void>.Continuation
  }

  private func hold(
    _ transfers: Transfers, _ way: Transfers.Way, _ file: String,
    began: @escaping @Sendable () -> Void
  ) -> Holder {
    let (wait, end) = AsyncStream<Void>.makeStream()
    let task = Task {
      try await transfers.inTurn(way, file) {
        began()
        for await _ in wait {}
      }
    }
    return Holder(task: task, end: end)
  }

  private func until(_ holds: () -> Bool) async throws {
    for _ in 0..<1000 where !holds() { try await Task.sleep(for: .milliseconds(5)) }
    #expect(holds())
  }

  @Test func aPhotoGoesBeforeTheRestOfAFilmAndWhatIsOpenedWaitsForNeither() async throws {
    let transfers = Transfers(.link)
    let began = Mutex<[String]>([])
    func note(_ name: String) -> @Sendable () -> Void {
      { began.withLock { $0.append(name) } }
    }
    let films = (0..<10).map { hold(transfers, .up, "film", began: note("\($0)")) }
    try await until { began.withLock { $0.count } == Transfers.Room.link.up }
    let photo = hold(transfers, .up, "photo", began: note("photo"))
    try await until { transfers.waiting == 5 }
    let opened = (0..<2).map { _ in hold(transfers, .opened, "opened", began: note("opened")) }
    try await until { began.withLock { $0.count } == Transfers.Room.link.all }
    #expect(began.withLock { $0.suffix(2) } == ["opened", "opened"])

    // A place that a part of the film leaves goes to the photo, which has none.
    let one = try #require(began.withLock { Int($0[0]) })
    films[one].end.finish()
    try await until { began.withLock { $0.count } == Transfers.Room.link.all + 1 }
    #expect(began.withLock { $0.last } == "photo")
    for film in films { film.end.finish() }
    for one in opened + [photo] { one.end.finish() }
    for one in films + opened + [photo] { try await one.task.value }
    #expect(began.withLock { $0.count } == 13)
  }

  @Test func whoIsCancelledWhileWaitingNeverBeginsAndTakesNoPlace() async throws {
    let transfers = Transfers(.link)
    let began = Mutex(0)
    let first = (0..<Transfers.Room.link.up).map { number in
      hold(transfers, .up, "\(number)") { began.withLock { $0 += 1 } }
    }
    try await until { began.withLock { $0 } == Transfers.Room.link.up }
    let gone = hold(transfers, .up, "gone") { Issue.record("it began") }
    try await until { transfers.waiting == 1 }
    gone.task.cancel()
    await #expect(throws: CancellationError.self) { try await gone.task.value }
    #expect(transfers.waiting == 0)
    for one in first { one.end.finish() }
    for one in first { try await one.task.value }
    // Every place is free again.
    let next = (0..<Transfers.Room.link.up).map { number in
      hold(transfers, .up, "\(number)") { began.withLock { $0 += 1 } }
    }
    try await until { began.withLock { $0 } == 2 * Transfers.Room.link.up }
    for one in next { one.end.finish() }
  }

  /// A talk full of pictures on a slow line, and one of them is tapped (FP-21).
  @Test func whatIsTappedGoesBeforeWhatAScreenLoadsByItself() async throws {
    let transfers = Transfers(.link)
    let began = Mutex<[String]>([])
    func start(_ way: Transfers.Way, _ name: String) -> Holder {
      hold(transfers, way, name) { began.withLock { $0.append(name) } }
    }
    let previews = (0..<12).map { start(.unasked, "\($0)") }
    try await until { transfers.waiting == 5 && began.withLock { $0.count } == 7 }
    let first = start(.opened, "first tap")
    try await until { began.withLock { $0.last } == "first tap" }

    // The next one has no place, and gets the one that is left before the previews that came earlier.
    let second = start(.opened, "second tap")
    try await until { transfers.waiting == 6 }
    let one = try #require(began.withLock { Int($0[0]) })
    previews[one].end.finish()
    try await until { began.withLock { $0.count } == 9 }
    #expect(began.withLock { $0.last } == "second tap")
    for one in previews { one.end.finish() }
    for one in [first, second] { one.end.finish() }
    for one in previews + [first, second] { try await one.task.value }
  }

  @Test func filesThatGoUpAndPreviewsTogetherLeaveOnePlaceToATap() async throws {
    let transfers = Transfers(.link)
    let began = Mutex<[String]>([])
    func start(_ way: Transfers.Way, _ name: String) -> Holder {
      hold(transfers, way, name) { began.withLock { $0.append(name) } }
    }
    let previews = (0..<4).map { start(.unasked, "preview \($0)") }
    try await until { began.withLock { $0.count } == 4 }
    let films = (0..<6).map { start(.up, "film \($0)") }
    try await until { transfers.waiting == 3 && began.withLock { $0.count } == 7 }
    let tapped = start(.opened, "tapped")
    try await until { began.withLock { $0.last } == "tapped" }
    for one in previews + films + [tapped] { one.end.finish() }
    for one in previews + films + [tapped] { try await one.task.value }
  }
}
