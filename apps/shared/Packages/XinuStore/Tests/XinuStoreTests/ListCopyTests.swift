import Foundation
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuStore

/// A list that a page has read stays on the device, so that the page is not empty without the Mac. It goes with the words
/// that are in it.
@Suite(.timeLimit(.minutes(2))) struct ListCopyTests {
  private let canary = "canary-5120"
  private let name = "routines"

  private func copy(_ words: String, at: Millis = 1000) -> ListCopy {
    ListCopy(json: Data("[\"\(words)\"]".utf8), readAt: at)
  }
  private func filled(_ location: StoreLocation = .memory) async throws -> Store {
    let store = try Store(location, of: "one")
    try await store.replace(with: snapshot(seq: 4))
    #expect(try await store.keepList(copy(canary), as: name, asked: store.link()))
    #expect(try await store.everyText().contains(canary))
    return store
  }
  private func purge(refs: [String] = [], reworded: [String]? = nil) -> EventFrame {
    event(
      5,
      .purgeApplied(
        XinuProtocol.PurgeApplied(
          n: 1, tombstoneId: "tmb_1", refs: refs, seqs: [], reworded: reworded, proof: proof)),
      in: nil)
  }

  @Test func itIsThereAtTheNextStartWithItsAge() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = try await filled(StoreLocation(folder: folder))
    try first.close()
    let second = try Store(StoreLocation(folder: folder), of: "one")
    let kept = try #require(try await second.list(name))
    #expect(kept.readAt == 1000 && kept.read(as: [String].self) == [canary])
    #expect(kept.read(as: [Int].self) == nil, "another form is no answer")
    #expect(try await second.list("tasks") == nil)
    try second.close()
  }

  @Test func theNewerOneTakesItsPlace() async throws {
    let store = try await filled()
    try await store.keepList(copy("newer", at: 2000), as: name, asked: store.link())
    #expect(try await store.list(name) == copy("newer", at: 2000))
    #expect(try await !store.everyText().contains(canary))
  }

  /// A list has words of things that a removal names only by their ids, so no list outlives one.
  @Test func aRemovalTakesEveryList() async throws {
    for removal in [purge(refs: [ulid("crd", 9)]), purge(reworded: [ulid("vw", 9)])] {
      let store = try await filled()
      try await store.apply([removal])
      #expect(try await store.list(name) == nil)
      #expect(try await !store.everyText().contains(canary))
    }
  }

  @Test func aRemovalThatThisDeviceMissedTakesThemToo() async throws {
    let store = try await filled()
    let missed = MissedEntry(
      kind: .purge, id: "tmb_1", refs: [thread], proof: proof, n: 1, seqs: [])
    try await store.replace(with: snapshot(seq: 9, ledgerN: 1, missed: [missed], threads: []))
    #expect(try await store.list(name) == nil)
  }

  /// It was asked for before the removal and came after it.
  @Test func anAnswerFromBeforeARemovalIsNotKept() async throws {
    let store = try await filled()
    let asked = try await store.link()
    try await store.apply([purge(refs: [thread])])
    #expect(try await !store.keepList(copy(canary), as: name, asked: asked))
    #expect(try await !store.everyText().contains(canary))
    #expect(try await store.keepList(copy("after"), as: name, asked: store.link()))
  }

  @Test func afterABackupItIsReadAnew() async throws {
    let store = try await filled()
    let asked = try await store.link()
    try await store.replace(with: snapshot(epoch: 2))
    #expect(try await store.list(name) == nil)
    #expect(try await !store.keepList(copy(canary), as: name, asked: asked))
  }

  @Test func aDeviceThatWasTakenBackHasNone() async throws {
    let store = try await filled()
    try await store.erase()
    #expect(try await store.list(name) == nil)
    #expect(try await !store.everyText().contains(canary))
  }

  @Test func afterAMonthWithoutTheMacItIsGone() async throws {
    let store = try await filled()
    try await store.noteContact(at: 1000)
    #expect(try await store.dropOldMirror(at: 1001 + Store.offlineLimit))
    #expect(try await store.list(name) == nil)
  }

  /// The list of a bot that is gone is asked for by nobody, so nothing would ever take its place.
  @Test func whatNobodyReadsForAMonthGoes() async throws {
    let store = try await filled()
    let later = 1001 + Store.offlineLimit
    try await store.keepList(copy("other", at: later), as: "tasks", asked: store.link())
    #expect(try await store.list(name) == nil)
    #expect(try await store.list("tasks") != nil)
  }
}
