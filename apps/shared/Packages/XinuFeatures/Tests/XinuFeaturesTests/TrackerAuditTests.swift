import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuStore

@testable import XinuFeatures
@testable import XinuSync

/// What a second audit found in the tables: whose word a value is, what an answer is about, and what this device keeps
/// (CHANGES 1379).
@MainActor @Suite struct TrackerAuditTests {
  private let alder = TrackerRows.id(1)
  private let lantern = TrackerRows.id(2)

  private func opened(_ host: TrackerFixture) async throws -> TrackerModel {
    let model = TrackerModel(space: "work", slug: host.page.slug, host: host)
    await model.load()
    try #require(model.copy != nil)
    return model
  }

  private func field(_ name: String) -> TrackerField {
    TrackerRows.dealFields.first { $0.name == name }!
  }

  // MARK: A yes on one row

  /// Two rows wait for one yes. `rows`: a Mac that says which lines are about which row.
  static func both(rows: Bool = true) -> ProposalRecord {
    let ids = [TrackerRows.id(1), TrackerRows.id(2)]
    let blocks = [
      "Alder Partners: stage\n- meeting\n+ passed\n  From a mail",
      "Lantern Fund: stage\n- lead\n+ meeting\n  From a mail",
    ]
    var source: JSONObject = ["records": .array(ids.map(JSONValue.string))]
    if rows {
      source["rows"] = .array(
        ids.enumerated().map { place, id in
          .object(["record": .string(id), "from": .integer(Int64(place * 5)), "lines": .integer(4)])
        })
    }
    return ProposalRecord(
      id: "prp_both", kind: .trackerField, target: "work/pipeline",
      diff: blocks.map { $0 + "\n" }.joined(separator: "\n"), origin: .untrusted,
      source: .object(source), tainted: true, state: .open, createdAt: 1_800_000_000_000)
  }

  @Test(arguments: [true, false])
  func anAnswerOnARowIsForThatRow(keeps: Bool) async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    host.proposals = [Self.both()]
    await model.readProposals()
    let waiting = try #require(model.proposals(for: alder).first)
    #expect(
      TrackerProposal.part(of: waiting, for: lantern)
        == .row("Lantern Fund: stage\n- lead\n+ meeting\n  From a mail"))
    await model.decide(waiting, for: alder, keeps: keeps)
    #expect(host.answers.map(\.records) == [[alder]] && host.answers.map(\.keeps) == [keeps])
    #expect(model.proposals(for: alder).isEmpty && model.proposals(for: lantern).count == 1)
  }

  /// Which lines are meant cannot be said here, so nothing is answered here.
  @Test func whatOnlyHoldsAsAWholeIsNotAnsweredOnOneRow() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    var odd = Self.both()
    odd.source = .object([
      "records": .array([.string(alder), .string(lantern)]),
      "rows": .array([
        .object(["record": .string(alder), "from": .integer(9), "lines": .integer(90)])
      ]),
    ])
    for proposal in [Self.both(rows: false), odd] {
      #expect(TrackerProposal.part(of: proposal, for: alder) == .elsewhere)
      await model.decide(proposal, for: alder, keeps: true)
    }
    #expect(host.answers.isEmpty)
  }

  @Test func theRowsOfAnAnswerGoAlong() {
    var answer = ProposalAnswer(keeps: false)
    #expect(answer.body == ["decision": .string("reject")])
    answer.records = [alder]
    let records = JSONValue.array([.string(alder)])
    #expect(answer.body == ["decision": .string("reject"), "records": records])
    answer.keeps = true
    #expect(answer.body == ["decision": .string("accept"), "records": records])
  }

  // MARK: What this device keeps

  private func nextStart(after host: TrackerFixture) async throws -> TrackerModel {
    let next = TrackerFixture(host.page, device: host.device)
    next.link = .unreachable
    return try await opened(next)
  }

  /// The connection goes right after the answer, so nothing is read again before the next start.
  @Test func theKeptCopyHasTheChangeThatWasJustMade() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = { host.failsToRead = true }
    #expect(await model.save(.string("passed"), in: field("stage"), of: row) == .saved)
    let next = try await nextStart(after: host)
    #expect(next.copy?.row(alder)?.data["stage"] == .string("passed"))
    #expect(next.copy?.rows.count == 4)
  }

  @Test func theKeptCopyHasTheValueOfSomebodyElse() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = {
      host.change(alder, ["stage": .string("passed")], by: .untrusted)
      host.failsToRead = true
    }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .conflict)
    let kept = try await nextStart(after: host).copy?.row(alder)
    #expect(kept?.data["stage"] == .string("passed") && kept?.origin == .untrusted)
  }

  @Test func aRemovedRowDoesNotComeBackWithTheNextStart() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = {
      host.page.rows.removeAll { $0.id == alder }
      host.failsToRead = true
    }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .failed)
    #expect(model.copy?.row(alder) == nil && model.copy?.unread == 0)
    let next = try await nextStart(after: host)
    #expect(next.copy?.row(alder) == nil && next.copy?.rows.count == 3 && next.copy?.unread == 0)
  }

  /// A reading from before the change is still being written down when the change is through.
  @Test func anOlderReadingDoesNotLieOverTheChange() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    let latch = Latch()
    host.whenWritten = { await latch.pass() }
    let reading = Task { await model.load() }
    try await eventually("the reading is whole") { await latch.isWaiting }
    host.before = { host.failsToRead = true }
    let saving = Task { await model.save(.string("passed"), in: field("stage"), of: row) }
    try await eventually("the change is there") {
      model.copy?.row(alder)?.data["stage"] == .string("passed")
    }
    for _ in 0..<20 { await Task.yield() }
    await latch.open()
    #expect(await saving.value == .saved)
    await reading.value
    let next = try await nextStart(after: host)
    #expect(next.copy?.row(alder)?.data["stage"] == .string("passed"))
  }

  /// Of a very long tracker only the first rows are read, and a view finds one behind them.
  @Test func aViewShowsARowThatIsNotAmongTheFirst() async throws {
    let count = TrackerModel.mostPages + 10
    var page = TrackerRows.page(
      "pipeline", TrackerRows.dealFields, key: ["firm"], views: ["overdue"],
      (1...count).map { TrackerRows.row($0, ["firm": .string("Firm \($0)")]) })
    page.total = count
    let host = TrackerFixture(page)
    host.rowsPerPage = 1
    let far = TrackerRows.id(count - 2)
    host.views = ["overdue": .init(columns: ["firm"], ids: [TrackerRows.id(2), far])]
    let model = try await opened(host)
    #expect(model.copy?.rows.count == TrackerModel.mostPages + 1)
    #expect(model.copy?.unread == 9)
    model.choice.view = "overdue"
    await model.settled()
    #expect(model.shown?.count == 2 && model.copy?.row(far) != nil)
  }

  // MARK: Whose word it is

  /// Somebody else was faster and wrote the very same. It is the owner's word only when theirs has been taken too.
  @Test func theSameValueOfTheOwnerIsSentOnceMore() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = { host.change(alder, ["stage": .string("lead")], by: .untrusted) }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .saved)
    #expect(host.sent.count == 2)
    #expect(host.page.rows[0].origin == .owner && host.page.rows[0].rev == 3)
    #expect(model.copy?.row(alder)?.origin == .owner && model.conflicts(of: alder).isEmpty)
  }

  @Test func whatBothLeftEmptyIsNotSentAgain() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = { host.change(alder, ["stage": .null], by: .untrusted) }
    #expect(await model.save(.null, in: field("stage"), of: row) == .saved)
    #expect(host.sent.count == 1)
  }

  // MARK: News

  /// It comes when everything is read and the rows are being put into words.
  @Test func aChangeDuringTheDrawingIsReadToo() async throws {
    let host = TrackerRows.dealsHost()
    let latch = Latch()
    let model = TrackerModel(
      space: "work", slug: host.page.slug, host: host,
      draws: { ask in
        await latch.pass()
        return await TrackerShown.of(ask)
      })
    let first = Task { await model.load() }
    try await eventually("the first rows are drawn") { await latch.isWaiting }
    // Nothing else is read any more, so only the news can lead to the newer row.
    for _ in 0..<20 { await Task.yield() }
    host.change(lantern, ["stage": .string("meeting")])
    host.trackerNews["work/pipeline"] = 1
    let second = Task { await model.follow() }
    for _ in 0..<20 { await Task.yield() }
    await latch.open()
    await first.value
    await second.value
    #expect(model.copy?.row(lantern)?.data["stage"] == .string("meeting"))
  }

  // MARK: What changed

  private func changes(of title: String) -> RecordHistoryAnswer {
    RecordHistoryAnswer(
      id: alder, space: "work", tracker: "pipeline", title: title, rev: 2, removed: false,
      revisions: [])
  }

  @Test func aRemovalTakesTheHistoryFromTheOpenSheet() async throws {
    let host = HarnessHost()
    host.histories[alder] = changes(of: "Gone for good")
    let model = RecordChangesModel(
      record: alder, stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.read()
    #expect(model.history?.title == "Gone for good")
    host.purges += 1
    #expect(model.history == nil)
    // The answer was on its way when more was removed.
    host.whenRead = { _ in
      host.whenRead = nil
      host.histories[alder] = changes(of: "Clean")
      host.purges += 1
    }
    await model.read()
    #expect(model.history?.title == "Clean")
  }

  @Test func anOlderPageFromBeforeARemovalIsNotAdded() async throws {
    let host = HarnessHost()
    var first = changes(of: "Clean")
    first.next = 1
    host.histories[alder] = first
    let model = RecordChangesModel(
      record: alder, stage: Stage(host: host, catalog: Catalog(registrations)))
    await model.read()
    host.whenRead = { _ in host.purges += 1 }
    await model.readMore()
    #expect(model.history == nil)
  }

  @Test func theSheetSaysHowManyRowsStayed() async throws {
    let host = HarnessHost()
    let model = RecordChangesModel(
      record: alder, stage: Stage(host: host, catalog: Catalog(registrations)))
    host.answer = .object([
      "id": .string(alder), "rev": .integer(3), "change": .string("changed"), "left": .integer(2),
    ])
    await model.undo(2, all: true)
    #expect(model.stayed == 2)
    #expect(RecordWords.stayed(1) == "One row was changed since and stays as it is.")
    host.answer = .object([:])
    await model.undo(3)
    #expect(model.stayed == 0)
  }

  @Test func aConfirmedValueIsNoChange() {
    func revision(_ before: String, _ after: String) -> RecordRevision {
      RecordRevision(
        rev: 2, at: 1, by: "You", origin: .owner, change: .changed,
        changes: [
          RecordChange(
            field: "stage", before: .string(before), after: .string(after), was: before, now: after)
        ], evidence: [], undone: false)
    }
    #expect(RecordWords.what(revision("lead", "lead")) == "confirmed")
    #expect(RecordWords.what(revision("lead", "passed")) == "changed")
  }
}
