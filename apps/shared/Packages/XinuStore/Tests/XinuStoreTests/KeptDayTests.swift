import Testing
import XinuProtocol

@testable import XinuStore

/// The day is kept whole and shown with no network, so what goes from this device must not stay in it.
@Suite("phone.today") struct KeptDayTests {
  private func day(_ title: String) -> Today {
    Today(
      asOf: 1, quiet: false,
      parts: [
        TodayPart(
          name: .due,
          rows: [TodayRow(id: "one", kind: "reminder", title: title, actions: [.done], more: [])])
      ])
  }

  private func kept() async throws -> Store {
    let store = try Store(.memory, of: "one")
    try await store.replace(with: snapshot(threads: [threadRecord()], cards: []))
    try await store.keepToday(day("first"), asked: store.link())
    return store
  }

  @Test func theLastDayIsKeptAndNoOtherOne() async throws {
    let store = try await kept()
    try await store.keepToday(day("second"), asked: store.link())
    #expect(try await store.today() == day("second"))
    try await store.erase()
    #expect(try await store.today() == nil)
  }

  /// A row can quote a talk or a card under a name of its own, so the whole day goes, whatever is removed.
  @Test(arguments: [true, false]) func whatIsRemovedTakesTheDayWithIt(isWorded: Bool) async throws {
    let store = try await kept()
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: isWorded ? [] : [thread], seqs: [],
      reworded: isWorded ? [ulid("crd", 1)] : nil, proof: proof)
    try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    #expect(try await store.today() == nil)
  }

  /// An answer that was on its way while something was removed may still hold it.
  @Test func aDayAskedForBeforeARemovalIsNotKept() async throws {
    let store = try await kept()
    let asked = try await store.link()
    let purge = XinuProtocol.PurgeApplied(
      n: 1, tombstoneId: "tmb_1", refs: [thread], seqs: [], proof: proof)
    try await store.apply([event(1, .purgeApplied(purge), in: nil)])
    #expect(try await store.keepToday(day("late"), asked: asked) == false)
    #expect(try await store.today() == nil)
  }

  @Test func otherNewsLeavesIt() async throws {
    let store = try await kept()
    try await store.apply([said(1, "a word")])
    #expect(try await store.today() == day("first"))
  }
}
