import Foundation
import Testing
import XinuProtocol

@testable import XinuStore

/// The list of the views that the owner keeps: there without a connection, and never older than what was heard since.
@Suite(.timeLimit(.minutes(2))) struct KeptViewTests {
  let store: Store
  let id = ulid("vw", 1)

  init() async throws {
    store = try Store(.memory, of: "one")
    try await store.replace(
      with: snapshot(seq: 4, threads: [threadRecord(), threadRecord(otherThread)]))
  }

  private func set(_ views: KeptView...) async throws {
    #expect(try await store.setKeptViews(views, asked: store.link()))
  }

  private var names: [String]? {
    get async throws { try await store.keptViews()?.map(\.name) }
  }

  private func says(_ seq: Int, _ id: ViewId, _ view: KeptView?) -> EventFrame {
    event(seq, .viewKept(ViewKept(viewId: id, view: view)))
  }

  @Test func whatWasChangedLastStandsFirst() async throws {
    #expect(try await store.keptViews() == nil, "nobody gave it a list")
    var heard = store.observeKeptViews().makeAsyncIterator()
    #expect(await heard.next() == .some(nil))
    try await set(keptView(1, "Old", changedAt: 1), keptView(2, "New", changedAt: 9))
    let views = try #require(await heard.next())
    #expect(views?.map(\.name) == ["New", "Old"])
  }

  @Test func whatIsHeardChangesTheList() async throws {
    try await set(keptView(1, "One", changedAt: 1), keptView(2, "Two", changedAt: 2))
    try await store.apply([says(5, ulid("vw", 3), keptView(3, "Three", changedAt: 3))])
    #expect(try await names == ["Three", "Two", "One"])
    try await store.apply([says(6, id, keptView(1, "The first", changedAt: 1))])
    #expect(try await names == ["Three", "Two", "The first"])
    // A bot changed it: it stands first, under its number.
    try await store.apply([event(7, .viewChanged(ViewChanged(viewId: id, rev: 4, blocks: [])))])
    let first = try #require(try await store.keptViews()?.first)
    #expect(first.name == "The first" && first.rev == 4 && first.changedAt == 7)
  }

  /// The rows of a tracker change many times a day. A list that jumps each time cannot be used.
  @Test func newerRowsMoveNothingInTheList() async throws {
    try await set(keptView(1, "One", changedAt: 1), keptView(2, "Two", changedAt: 2))
    let rows = ViewChanged(viewId: id, rev: 4, blocks: ["last"], data: true)
    try await store.apply([event(5, .viewChanged(rows))])
    #expect(try await names == ["Two", "One"])
    let last = try #require(try await store.keptViews()?.last)
    #expect(last.rev == 4 && last.changedAt == 1)
  }

  /// What the owner removed is not left behind on a device.
  @Test func whatIsRemovedTakesItsCopyAlong() async throws {
    try await set(keptView(1, "kept-secret"))
    let asked = try await store.link()
    let copy = KitView(id: id, rev: 1, title: "kept-secret", blocks: [])
    try await store.keepView(copy, of: thread)
    try await store.apply([says(5, id, nil)])
    #expect(try await store.keptViews() == [])
    #expect(try await !store.keepView(copy, of: thread, asked: asked))
    #expect(try await store.view(id) == nil)
  }

  @Test func aWholeListDropsOnlyCopiesThatLeftIt() async throws {
    try await set(keptView(1), keptView(2))
    let asked = try await store.link()
    let copy = KitView(id: id, rev: 1, title: "Gone", blocks: [])
    try await store.keepView(copy, of: thread)
    for n in [2, 3] {
      try await store.keepView(
        KitView(id: ulid("vw", n), rev: 1, title: "Stays", blocks: []), of: thread)
    }
    try await set(keptView(2))
    #expect(try await !store.keepView(copy, of: thread, asked: asked))
    #expect(try await store.view(id) == nil)
    #expect(try await store.view(ulid("vw", 2)) != nil)
    #expect(try await store.view(ulid("vw", 3)) != nil, "never kept")
  }

  /// One event of a list that this device never had does not make a list with one view in it.
  @Test func withoutAListNothingIsMade() async throws {
    try await store.apply([says(5, id, keptView(1))])
    #expect(try await store.keptViews() == nil)
  }

  @Test(arguments: [false, true]) func aListFromBeforeAChangeIsNotTaken(isRemoval: Bool)
    async throws
  {
    let asked = try await store.link()
    if isRemoval {
      let purge = XinuProtocol.PurgeApplied(
        n: 1, tombstoneId: "tmb_1", refs: [id], seqs: [], proof: proof)
      try await store.apply([event(5, .purgeApplied(purge), in: nil)])
    } else {
      try await store.apply([says(5, id, nil)])
    }
    #expect(try await store.setKeptViews([keptView(1, "kept-secret")], asked: asked) == false)
    #expect(try await !store.everyText().contains("kept-secret"))
    #expect(try await store.setKeptViews([], asked: store.link()))
  }

  @Test(arguments: [thread, ulid("vw", 1), ulid("crd", 1)])
  func aPurgeTakesItOutOfTheList(_ ref: String) async throws {
    try await set(keptView(1, "kept-secret"), keptView(2, "Stays", in: otherThread))
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [ref], seqs: [], proof: proof)
    try await store.apply([event(5, .purgeApplied(purge), in: nil)])
    #expect(try await names == ["Stays"])
    #expect(try await !store.everyText().contains("kept-secret"))
  }

  /// The words that went can be the name that the owner gave it.
  @Test func aNameThatLostWordsIsNotKept() async throws {
    try await set(keptView(1, "kept-secret"), keptView(2, "Stays"))
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: [id], proof: proof)
    try await store.apply([event(5, .purgeApplied(purge), in: nil)])
    #expect(try await names == ["Stays"])
    #expect(try await !store.everyText().contains("kept-secret"))
  }

  @Test func aSnapshotAtTheSameCursorKeepsThoseOfItsThreads() async throws {
    try await set(keptView(1, "One"), keptView(2, "Two", in: otherThread))
    try await store.replace(with: snapshot(seq: 4, threads: [threadRecord(otherThread)]))
    #expect(try await names == ["Two"])
  }

  /// The thread and original card can outlive both the keep and the removal.
  @Test(arguments: [false, true]) func aSnapshotThatMissedARemovalHidesTheCopy(wasListed: Bool)
    async throws
  {
    let stays = keptView(2)
    let gone = keptView(1, "Gone")
    var card = CardRecord(
      id: gone.cardId, threadId: thread, state: .open, createdBy: .bot,
      fallback: "Gone\nSpent: 12 EUR", body: .view(ViewCard(viewId: id, rev: 1)))
    try await store.replace(with: snapshot(seq: 4, cards: [card]))
    #expect(try await store.card(gone.cardId)?.fallback == card.fallback)
    if wasListed { try await set(gone, stays) }
    let asked = try await store.link()
    let copy = KitView(id: id, rev: 1, title: "Gone", blocks: [])
    try await store.keepView(copy, of: thread)
    try await store.keepView(KitView(id: stays.id, rev: 1, title: "Stays", blocks: []), of: thread)
    try await store.keepState(["day": .integer(2)], of: stays.id)
    card.fallback = nil
    var heard = store.observeRevision(of: id).makeAsyncIterator()
    #expect(await heard.next() == .some(1))
    try await store.replace(with: snapshot(seq: 9, cards: [card]))
    #expect(try await store.card(gone.cardId) == card)
    #expect(try await store.keptViews() == nil)
    #expect(try await store.view(id) == nil)
    #expect(await heard.next() == .some(nil))
    #expect(try await !store.setKeptViews([gone, stays], asked: asked))
    #expect(try await !store.keepView(copy, of: thread, asked: asked))
    try await set(stays)
    #expect(try await store.view(id) == nil)
    #expect(try await !store.everyText().contains("Gone"))
    #expect(try await store.view(stays.id)?.state == ["day": .integer(2)])
  }

  @Test func aDirectReadingAfterTheSnapshotConfirmsAnOrdinaryCard() async throws {
    let copy = KitView(id: id, rev: 1, title: "Trains", blocks: [])
    try await store.keepView(copy, of: thread)
    try await store.replace(with: snapshot(seq: 9))
    #expect(try await store.view(id) == nil)
    #expect(try await store.keepView(copy, of: thread, asked: store.link()))
    try await set()
    #expect(try await store.view(id)?.view == copy)
  }

  /// The one that came back from a backup can keep others, so its list is read anew.
  @Test func aRestoreEndsTheList() async throws {
    let asked = try await store.link()
    try await set(keptView(1, "of before"))
    try await store.replace(with: snapshot(epoch: 2))
    #expect(try await store.keptViews() == nil)
    #expect(try await store.setKeptViews([keptView(1, "of before")], asked: asked) == false)
  }

  @Test func itGoesWithAllElse() async throws {
    try await set(keptView(1, "kept-secret"))
    try await store.erase()
    #expect(try await store.keptViews() == nil)
    #expect(try await !store.everyText().contains("kept-secret"))
  }
}
