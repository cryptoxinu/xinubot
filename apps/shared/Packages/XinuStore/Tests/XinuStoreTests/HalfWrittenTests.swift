import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// What the owner has begun to write on a card stays with the card, and goes with it.
@Suite struct HalfWrittenTests {
  private let card = ulid("crd", 1)
  private let words: JSONObject = ["text": .string("At ni")]

  private func question(
    _ state: CardState = .open, _ n: Int = 1, in thread: ThreadId = thread
  ) -> CardRecord {
    CardRecord(
      id: ulid("crd", n), threadId: thread, state: state, createdBy: .bot,
      body: .question(QuestionCard(prompt: "When?", allowFreeText: true)))
  }

  private func begun(_ location: StoreLocation = .memory) async throws -> Store {
    let store = try Store(location, of: "one")
    try await store.replace(with: snapshot(cards: [question(), question(.open, 2)]))
    try await store.keep(halfWritten: words, on: card)
    return store
  }

  @Test func itIsThereWhenTheStoreOpensAgain() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let place = StoreLocation(folder: folder, key: Data(repeating: 7, count: 32))
    let first = try await begun(place)
    try await first.keep(halfWritten: ["text": .string("At nine")], on: card)
    try first.close()
    let second = try Store(place, of: "one")
    #expect(try await second.halfWritten(on: card) == ["text": .string("At nine")])
    #expect(try await second.halfWritten(on: ulid("crd", 2)) == nil)
    #expect(try await second.hasHalfWritten())
    // A new snapshot in which the card still asks changes nothing.
    try await second.replace(with: snapshot(seq: 5, cards: [question()]))
    #expect(try await second.halfWritten(on: card) != nil)
    try await second.keep(halfWritten: nil, on: card)
    #expect(try await !second.hasHalfWritten())
    try second.close()
  }

  @Test func itGoesWithTheAnswerOfAnotherDevice() async throws {
    let store = try await begun()
    try await store.apply([event(1, .cardUpdated(CardChanged(card: question(.resolved))))])
    #expect(try await !store.hasHalfWritten())
    // The last letter came after the answer.
    try await store.keep(halfWritten: words, on: card)
    #expect(try await !store.hasHalfWritten())
  }

  @Test func itGoesWithACardThatNoLongerAsks() async throws {
    let store = try await begun()
    try await store.replace(with: snapshot(seq: 5, cards: [question(.open, 2)]))
    #expect(try await !store.hasHalfWritten())
  }

  @Test(arguments: [ulid("crd", 1), thread]) func aPurgeTakesItAlong(_ ref: String) async throws {
    let store = try await begun()
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [ref], seqs: [], proof: proof)
    try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    #expect(try await !store.hasHalfWritten())
  }

  @Test func anUnpairTakesItAlong() async throws {
    let store = try await begun()
    try await store.erase()
    #expect(try await !store.hasHalfWritten())
  }
}
