import Foundation
import Synchronization
import Testing
import XinuPlatform

@Suite struct PushAddressTests {
  private let there = Data([1, 2])

  @Test func afterTheLimitTheSystemIsAskedAgain() async throws {
    let asked = Mutex(0)
    let address = PushAddress(limit: .milliseconds(10)) { asked.withLock { $0 += 1 } }
    for time in 1...2 {
      await #expect(throws: PushAddress.Failure.noAnswer) { try await address.value() }
      #expect(asked.withLock { $0 } == time)
    }
  }

  @Test func anAddressThatComesLateIsTakenByTheNextOne() async throws {
    let address = PushAddress(limit: .milliseconds(10)) {}
    await #expect(throws: PushAddress.Failure.noAnswer) { try await address.value() }
    address.came(.success(there))
    #expect(try await address.value() == there)
    // Once. After that the system is asked again, and nobody is given one that was taken back.
    address.came(.success(there))
    address.forget()
    await #expect(throws: PushAddress.Failure.noAnswer) { try await address.value() }
  }

  @Test func whoWaitsGetsTheAnswer() async throws {
    let (asked, heard) = AsyncStream<Void>.makeStream()
    let address = PushAddress { heard.yield() }
    let waiting = Task { try await address.value() }
    for await _ in asked { break }
    address.came(.success(there))
    #expect(try await waiting.value == there)
  }

  @Test func whoIsCancelledWaitsNoLonger() async throws {
    let (asked, heard) = AsyncStream<Void>.makeStream()
    let address = PushAddress { heard.yield() }
    let waiting = Task { try await address.value() }
    for await _ in asked { break }
    waiting.cancel()
    await #expect(throws: CancellationError.self) { try await waiting.value }
  }
}
