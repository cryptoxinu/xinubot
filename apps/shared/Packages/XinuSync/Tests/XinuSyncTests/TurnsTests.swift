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
    let transfers = Transfers()
    let began = Mutex<[String]>([])
    func note(_ name: String) -> @Sendable () -> Void {
      { began.withLock { $0.append(name) } }
    }
    let films = (0..<10).map { _ in hold(transfers, .up, "film", began: note("film")) }
    try await until { began.withLock { $0.count } == Transfers.mostUp }
    let photo = hold(transfers, .up, "photo", began: note("photo"))
    try await until { transfers.waiting == 5 }
    let opened = (0..<3).map { _ in hold(transfers, .down, "opened", began: note("opened")) }
    try await until { began.withLock { $0.count } == Transfers.most }
    #expect(began.withLock { $0.suffix(2) } == ["opened", "opened"])

    // A place that a film leaves goes to the photo, which has none.
    for film in films { film.end.finish() }
    try await until { began.withLock { $0.contains("photo") } }
    #expect(began.withLock { $0[Transfers.most] } == "photo")
    for one in opened + [photo] { one.end.finish() }
    for one in films + opened + [photo] { try await one.task.value }
    #expect(began.withLock { $0.count } == 14)
  }

  @Test func whoIsCancelledWhileWaitingNeverBeginsAndTakesNoPlace() async throws {
    let transfers = Transfers()
    let began = Mutex(0)
    let first = (0..<Transfers.mostUp).map { number in
      hold(transfers, .up, "\(number)") { began.withLock { $0 += 1 } }
    }
    try await until { began.withLock { $0 } == Transfers.mostUp }
    let gone = hold(transfers, .up, "gone") { Issue.record("it began") }
    try await until { transfers.waiting == 1 }
    gone.task.cancel()
    await #expect(throws: CancellationError.self) { try await gone.task.value }
    #expect(transfers.waiting == 0)
    for one in first { one.end.finish() }
    for one in first { try await one.task.value }
    // Every place is free again.
    let next = (0..<Transfers.mostUp).map { number in
      hold(transfers, .up, "\(number)") { began.withLock { $0 += 1 } }
    }
    try await until { began.withLock { $0 } == 2 * Transfers.mostUp }
    for one in next { one.end.finish() }
  }
}
