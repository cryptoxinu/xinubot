import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

@Suite(.timeLimit(.minutes(2))) struct QuickRowTests {
  @Test func aQuestionAndItsWordsAreThereAfterARestart() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await first.quickQuestions().all.isEmpty)
    let asked = QuickQuestion(bot: "mara", space: "work")
    try await first.keep(QuickQuestions([asked]))
    try await first.type(unsent("canary question"), in: asked.id)
    try first.close()

    let second = try Store(StoreLocation(folder: folder), of: "one")
    #expect(try await second.quickQuestions().all == [asked])
    #expect(try await second.composer(asked.id).text.text == "canary question")
  }

  /// No talk has these words, and all the same they are not lost: the panel shows them.
  @Test func theWordsOfAQuestionAreNoLeftOversAndNeverGoToTheDaemon() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
    let asked = QuickQuestion()
    try await store.keep(QuickQuestions([asked]))
    try await store.type(unsent("canary question"), in: asked.id)
    #expect(try await store.leftOvers().isEmpty)
    #expect(try await store.threadsWithUnsentText().isEmpty)
    #expect(try await store.unsentTexts() == 1, "unpairing would take it along, and says so")
  }

  @Test func theWordsGoWithTheirQuestion() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
    let (one, two) = (QuickQuestion(), QuickQuestion())
    try await store.keep(QuickQuestions([one, two]))
    for asked in [one, two] { try await store.type(unsent("canary \(asked.id)"), in: asked.id) }
    try await store.type(unsent("of a talk"), in: thread)
    try await store.keep(QuickQuestions([two]))
    #expect(try await store.composer(one.id).text.isEmpty)
    #expect(try await store.composer(two.id).text.text == "canary \(two.id)")
    #expect(try await store.composer(thread).text.text == "of a talk")
  }

  @Test func nothingOfItOutlivesThePairing() async throws {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot())
    try await store.keep(QuickQuestions([QuickQuestion(bot: "mara", space: "work")]))
    try await store.erase()
    #expect(try await store.quickQuestions().all.isEmpty)
  }
}
