import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// What the owner ordered in the open app is signed at most once for each card (R-703).
@Suite(.timeLimit(.minutes(2))) struct OrderedTests {
  private func card(_ n: Int, ordered: Bool?, state: CardState = .open) -> CardRecord {
    let body = ApprovalCard(
      actionId: ulid("act", n), summary: "Book the boat", target: [:], machine: "host",
      payload: "", digestInput: "{}", expiresAt: hour, epoch: 1, policyVersion: 1,
      rule: "ask", floor: false, earlier: [], choices: [.once, .deny], covers: [],
      ordered: ordered)
    return CardRecord(
      id: ulid("crd", n), threadId: thread, state: state, createdBy: .engine,
      body: .approval(body))
  }
  private let hour: Millis = 3_600_000

  @Test func onlyOpenCardsThatWereOrderedAreShown() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(
      with: snapshot(cards: [
        card(1, ordered: true), card(2, ordered: nil), card(3, ordered: false),
        card(4, ordered: true, state: .resolved),
      ]))
    var seen = store.observeOrdered().makeAsyncIterator()
    #expect(await seen.next()?.map(\.id) == [ulid("crd", 1)])
  }

  @Test func eachCardHasOneTryAlsoAfterANewStart() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let one = ulid("crd", 1)
    let first = try Store(StoreLocation(folder: folder), of: "one")
    try await first.replace(with: snapshot(cards: [card(1, ordered: true)]))
    #expect(try await first.beginSigning(ordered: one))
    #expect(try await first.beginSigning(ordered: one) == false)
    try first.close()
    let second = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await second.beginSigning(ordered: one) == false)
    // The Mac says all of it anew, as after a long time without a connection.
    try await second.replace(with: snapshot(seq: 5, cards: [card(1, ordered: true)]))
    #expect(try await second.beginSigning(ordered: one) == false)
  }

  @Test func aCardThatIsGoneOrAnsweredHasNone() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot(cards: [card(1, ordered: true, state: .resolved)]))
    #expect(try await store.beginSigning(ordered: ulid("crd", 1)) == false)
    #expect(try await store.beginSigning(ordered: ulid("crd", 2)) == false)
  }

  /// The owner has just answered it by hand, and the answer is on its way.
  @Test func aCardWithAnAnswerOnItsWayHasNone() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot(cards: [card(1, ordered: true)]))
    try await store.enqueue(
      Mutation(
        kind: .decision, route: "POST /actions/\(ulid("act", 1))/decision",
        threadId: thread, cardId: ulid("crd", 1)),
      id: UUID(), at: 0)
    #expect(try await store.beginSigning(ordered: ulid("crd", 1)) == false)
  }
}
