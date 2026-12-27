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
@Suite(.timeLimit(.minutes(2))) struct ViewTests {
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
    #expect(try await store.view(id) == ViewCopy(view: view(1), state: ["most": .integer(80)]))
    // A newer revision does not move what the owner chose.
    try await store.keepView(view(2), of: thread)
    #expect(try await store.view(id) == ViewCopy(view: view(2), state: ["most": .integer(80)]))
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

  @Test func aSnapshotAtTheSameCursorKeepsTheViewsOfItsThreads() async throws {
    try await store.keepView(view(1), of: thread)
    try await store.replace(with: snapshot())
    #expect(try await store.view(id) != nil)
    try await store.replace(with: snapshot(threads: [threadRecord(otherThread)]))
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
  /// A view loses words under the revision that it has, so the copy goes and is read again.
  @Test(arguments: [false, true]) func aViewThatLostWordsIsNotKept(bySnapshot: Bool) async throws {
    let other = ulid("vw", 2)
    try await store.keepView(view(2, "kept-secret"), of: thread)
    try await store.keepView(
      KitView(id: other, rev: 1, title: "Stays", blocks: []), of: thread)
    var heard = store.observeRevision(of: id).makeAsyncIterator()
    #expect(await heard.next() == .some(2))
    if bySnapshot {
      let missed = MissedEntry(
        kind: .purge, id: "tmb_1", refs: [], proof: proof, n: 1, seqs: [], reworded: [thread, id])
      try await store.replace(with: snapshot(seq: 9, ledgerN: 1, missed: [missed]))
      try await store.setKeptViews([keptView(2)], asked: store.link())
    } else {
      let purge = XinuProtocol.PurgeApplied(
        n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: [thread, id], proof: proof)
      try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    }
    #expect(try await !store.everyText().contains("kept-secret"))
    #expect(await heard.next() == .some(nil))
    #expect(try await store.view(other)?.view.title == "Stays")
    #expect(try await store.thread(thread).thread?.id == thread, "only a few words of it went")
  }

  @Test func anAnswerFromBeforeARemovalIsNotKept() async throws {
    let asked = try await store.link()
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: [id], proof: proof)
    try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    #expect(try await store.keepView(view(1, "kept-secret"), of: thread, asked: asked) == false)
    #expect(try await !store.everyText().contains("kept-secret"))
    #expect(try await store.keepView(view(1), of: thread, asked: store.link()))
  }

  /// The one that came back from a backup counts on from an earlier revision, and can have another view under this one.
  @Test func aRestoreEndsTheCopies() async throws {
    let asked = try await store.link()
    try await store.keepView(view(5, "of before"), of: thread)
    try await store.replace(with: snapshot(epoch: 2))
    #expect(try await store.view(id) == nil)
    #expect(try await store.keepView(view(5, "of before"), of: thread, asked: asked) == false)
    try await store.keepView(view(3, "of the backup"), of: thread, asked: store.link())
    #expect(try await store.view(id)?.view.title == "of the backup")
    try await store.apply([event(1, .viewChanged(ViewChanged(viewId: id, rev: 4, blocks: [])))])
    var heard = store.observeRevision(of: id).makeAsyncIterator()
    #expect(await heard.next() == .some(4))
  }
}
