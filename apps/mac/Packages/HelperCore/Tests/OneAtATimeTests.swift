import HelperTestSupport
import Synchronization
import Testing

@testable import HelperCore

@Suite("one-at-a-time") struct OneAtATimeTests {
  @Test func whoAsksDuringARunGetsANewerOne() async {
    let looks = OneAtATime()
    let started = Mutex(0)
    let finished = Mutex(0)
    let gate = AsyncStream.makeStream(of: Void.self)
    let first = Task {
      await looks.run {
        started.withLock { $0 += 1 }
        for await _ in gate.stream { break }
        finished.withLock { $0 += 1 }
      }
    }
    await until { started.withLock { $0 } == 1 }
    let later = (0..<5).map { _ in
      Task {
        await looks.run {
          // The run that was under way has ended, so nothing old is written over this one.
          #expect(finished.withLock { $0 } == 1)
          started.withLock { $0 += 1 }
        }
      }
    }
    for _ in 0..<100 { await Task.yield() }
    #expect(started.withLock { $0 } == 1)
    gate.continuation.yield()
    await first.value
    for task in later { await task.value }
    // Those who asked while it ran share one run; who asks afterwards gets another.
    #expect((2...6).contains(started.withLock { $0 }))
    let before = started.withLock { $0 }
    await looks.run { started.withLock { $0 += 1 } }
    #expect(started.withLock { $0 } == before + 1)
  }
}
