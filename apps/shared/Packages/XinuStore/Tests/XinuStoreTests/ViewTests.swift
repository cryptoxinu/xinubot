import Foundation
import Testing
import XinuProtocol

@testable import XinuStore

private func view(_ rev: Int, _ title: String = "Trains") -> KitView {
  KitView(
    id: ulid("vw", 1), rev: rev, title: title,
    blocks: [.text(ProseBlock(id: "words", text: "\(title), the revision \(rev)"))])
}

/// Views on the device: there without a connection, gone with their thread.
@Suite struct ViewTests {
  let store: Store
  let id = ulid("vw", 1)

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot(threads: [threadRecord(), threadRecord(otherThread)]))
  }

  @Test func aViewIsKeptWithWhatStandsInItsControls() async throws {
    #expect(try await store.view(id) == nil)
    try await store.keepView(view(1), of: thread)
    try await store.keepState(["most": .integer(80)], of: id)
    #expect(try await store.view(id) == KeptView(view: view(1), state: ["most": .integer(80)]))
    // A newer revision does not move what the owner chose.
    try await store.keepView(view(2), of: thread)
    #expect(try await store.view(id) == KeptView(view: view(2), state: ["most": .integer(80)]))
  }

  @Test func aLateAnswerReplacesNothingNewer() async throws {
    try await store.keepView(view(3), of: thread)
    try await store.keepView(view(2), of: thread)
    #expect(try await store.view(id)?.view.rev == 3)
  }

  @Test func theDaemonSaysThatThereIsANewerOne() async throws {
    try await store.keepView(view(1), of: thread)
    var heard = store.observeRevision(of: id).makeAsyncIterator()
    #expect(await heard.next() == .some(1))
    let change = ViewChanged(viewId: id, rev: 4, blocks: ["words"])
    try await store.apply([event(1, .viewChanged(change))])
    #expect(await heard.next() == .some(4))
    // What was read stays readable until the newer one is there.
    #expect(try await store.view(id)?.view.rev == 1)
  }

  @Test func aSnapshotKeepsTheViewsOfItsThreads() async throws {
    try await store.keepView(view(1), of: thread)
    try await store.replace(with: snapshot(seq: 5))
    #expect(try await store.view(id) != nil)
    try await store.replace(with: snapshot(seq: 9, threads: [threadRecord(otherThread)]))
    #expect(try await store.view(id) == nil)
  }

  @Test(arguments: [thread, ulid("vw", 1)]) func aPurgeTakesTheViewAlong(_ ref: String) async throws
  {
    try await store.keepView(view(1, "kept-secret"), of: thread)
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [ref], seqs: [], proof: proof)
    try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    #expect(try await store.view(id) == nil)
    #expect(try await !store.everyText().contains("kept-secret"))
  }
}
