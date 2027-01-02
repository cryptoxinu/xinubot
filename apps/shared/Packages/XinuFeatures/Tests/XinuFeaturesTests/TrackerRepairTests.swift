import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// What an audit found in the table of a tracker (CHANGES 1327), and what it keeps and hears of (CHANGES 1325).
@MainActor @Suite struct TrackerRepairTests {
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

  // MARK: Removals

  /// The question was sent before something was deleted for good, and the answer repeats what is gone.
  @Test func anAnswerFromBeforeARemovalIsNotShown() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = {
      host.change(alder, ["stage": .string("passed"), "firm": .string("Gone for good")])
      host.purges += 1
      host.change(alder, ["firm": .string("Alder Partners")])
      host.failsToRead = true
    }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .failed)
    #expect(model.conflicts(of: alder).isEmpty)
    #expect(model.copy == nil)
    #expect(model.refusal(of: alder) == TrackerWords.overtaken)
  }

  @Test func aReadingThatARemovalOvertookIsDoneAgain() async throws {
    let host = TrackerRows.dealsHost()
    host.whenRead = { _ in
      host.whenRead = nil
      host.change(alder, ["firm": .string("Alder")])
      host.purges += 1
    }
    let model = try await opened(host)
    #expect(model.copy?.row(alder)?.data["firm"] == .string("Alder"))
  }

  @Test func theWordsOfAFilterGoWithWhatWasDeleted() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    model.choice = TrackerChoice(
      sort: .init(field: "firm", isDown: true), only: .value(field: "stage", "lead"),
      words: "lantern")
    host.purges += 1
    #expect(model.choice == TrackerChoice(sort: .init(field: "firm", isDown: true)))
    await model.load()
    #expect(model.shown?.count == 4)
  }

  // MARK: Two questions at once

  @Test func anActionAnswersTheConflictThatItNames() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .conflict)
    let stage = try #require(model.conflicts(of: alder).first)
    #expect(
      await model.save(.string("2027-05-01"), in: field("next_step_due"), of: row) == .conflict)
    #expect(model.conflicts(of: alder).map(\.field.name) == ["stage", "next_step_due"])
    host.before = { host.change(alder, ["firm": .string("Alder & Co")]) }
    let newer = try #require(model.copy?.row(alder))
    #expect(await model.save(.string("Alder"), in: field("firm"), of: newer) == .conflict)
    let names = Set(model.conflicts(of: alder).map(\.field.name))
    #expect(names.isSuperset(of: ["stage", "firm"]))
    // The button of the first one was drawn before the second one came.
    let sent = host.sent.count
    _ = await model.takeMine(stage)
    let op = try #require(host.sent[sent...].first?.body["op"])
    guard case .object(let fields) = op else { throw WrongBody() }
    #expect(fields["values"] == .object(["stage": .string("lead")]))
    #expect(model.conflicts(of: alder).contains { $0.field.name == "firm" })
  }

  @Test func aConflictSaysWhoseWordStandsThere() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = {
      host.change(alder, ["stage": .string("passed")], by: .untrusted)
      host.failsToRead = true
    }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .conflict)
    #expect(model.conflicts(of: alder).first?.row.origin == .untrusted)
    #expect(model.copy?.row(alder)?.origin == .untrusted)
  }

  // MARK: Every digit

  @Test(arguments: [
    ("0.004", "0.004"), ("-0.004", "-0.004"), ("9007199254740991", "9,007,199,254,740,991"),
    ("-3", "-3"), ("0.5", "0.5"),
  ])
  func aNumberStaysTheOneThatWasWritten(text: String, shown: String) throws {
    let english = Locale(identifier: "en_US")
    let number = TrackerField(name: "value", type: .number)
    guard case .value(let value) = TrackerEntry.read(text, number, locale: english) else {
      Issue.record("\(text) was refused")
      return
    }
    #expect(TrackerEntry.text(value, number, locale: english) == text)
    let decimal = try #require(TrackerOrder.decimal(value))
    #expect(TrackerWords.figure(decimal, locale: english) == shown)
  }

  @Test(arguments: [
    "-9223372036854775808", "9223372036854775808", "9007199254740993.0", "0.12345678901234567891",
    "9007199254740992",
  ])
  func aNumberThatCannotBeKeptIsRefused(text: String) {
    let number = TrackerField(name: "value", type: .number)
    let read = TrackerEntry.read(text, number, locale: Locale(identifier: "en_US"))
    guard case .problem = read else {
      Issue.record("\(text) became \(read)")
      return
    }
  }

  @Test func theTableRoundsNothing() async throws {
    let page = TrackerRows.page(
      "samples", [TrackerField(name: "value", type: .number)], key: ["value"],
      [
        TrackerRows.row(1, ["value": .number(0.004)]),
        TrackerRows.row(2, ["value": .integer(9_007_199_254_740_991)]),
      ])
    let model = try await opened(TrackerFixture(page))
    guard case .table(let table)? = model.shown?.view?.blocks.first else { throw WrongBody() }
    let cells = table.rows.compactMap { $0.cells["c0"] }
    #expect(
      cells == [
        .string(TrackerWords.figure(Decimal(string: "0.004")!)),
        .string(TrackerWords.figure(Decimal(9_007_199_254_740_991))),
      ])
  }

  // MARK: What may be empty

  @Test func aRowKeepsOnePartOfItsName() throws {
    let fields = [TrackerField(name: "firm", type: .text), TrackerField(name: "city", type: .text)]
    let both = TrackerRows.row(1, ["firm": .string("Alder"), "city": .string("Oslo")])
    let one = TrackerRows.row(2, ["firm": .string("Alder"), "city": .string(" ")])
    let copy = TrackerCopy(
      TrackerRows.page("firms", fields, key: ["firm", "city"], [both, one]), readAt: .now)
    #expect(copy.mayEmpty(fields[0], of: both) && copy.mayEmpty(fields[1], of: both))
    #expect(!copy.mayEmpty(fields[0], of: one))
  }

  // MARK: Many rows

  private static func many(_ count: Int) -> TrackerPage {
    TrackerRows.page(
      "pipeline", TrackerRows.dealFields, key: ["firm"],
      (0..<count).map { number in
        let digits = String(number)
        let id = "rec_01JZ" + String(repeating: "0", count: 22 - digits.count) + digits
        return TrackerRow(
          id: id, rev: 1,
          data: [
            "firm": .string("Firm \(number)"), "stage": .string("lead"),
            "amount": TrackerRows.money(Int64(number), "EUR"),
          ], shown: [:], origin: .owner, updatedAt: 1)
      })
  }

  /// Typing goes on while thousands of rows are searched.
  @Test func theMainActorIsFreeWhileManyRowsAreSearched() async throws {
    let host = TrackerFixture(Self.many(5_000))
    host.rowsPerPage = 1_000
    let model = try await opened(host)
    let clock = ContinuousClock()
    let held = clock.measure {
      for words in ["f", "fi", "firm 49", "firm 499", "firm 4999"] { model.choice.words = words }
    }
    #expect(held < .milliseconds(300))
    await model.settled()
    #expect(model.shown?.choice.words == "firm 4999")
    #expect(model.shown?.count == 1)
  }

  /// The older question is answered last.
  @Test func anOlderResultNeverReplacesANewerOne() async throws {
    let gate = Gate()
    let host = TrackerRows.dealsHost()
    let model = TrackerModel(
      space: "work", slug: host.page.slug, host: host,
      draws: { ask in
        let shown = await TrackerShown.of(ask)
        if ask.choice.words == "alder" { await gate.wait() }
        return shown
      })
    await model.load()
    model.choice.words = "alder"
    try await eventually("the first search waits") { await gate.isWaiting }
    model.choice.words = "lantern"
    try await eventually("the second is there") { model.shown?.choice.words == "lantern" }
    await gate.open()
    for _ in 0..<20 { await Task.yield() }
    #expect(model.shown?.choice.words == "lantern")
  }

  private actor Gate {
    private var waiter: CheckedContinuation<Void, Never>?
    var isWaiting: Bool { waiter != nil }
    func wait() async { await withCheckedContinuation { waiter = $0 } }
    func open() {
      waiter?.resume()
      waiter = nil
    }
  }

  // MARK: After a restart, and news

  @Test func theRowsOutliveARestart() async throws {
    let first = TrackerRows.dealsHost()
    _ = try await opened(first)
    let host = TrackerFixture(first.page, device: first.device)
    host.link = .unreachable
    let model = try await opened(host)
    #expect(host.asked.isEmpty)
    #expect(model.copy?.rows.count == 4)
    #expect(model.copy?.people == ["ent_ada": "Ada Example"])
    model.choice.view = "overdue"
    await model.settled()
    #expect(model.shown?.count == 2)
    // A removal takes the copy along.
    host.purges += 1
    await model.load()
    #expect(model.copy == nil)
  }

  @Test func aTrackerThatIsGoneLeavesNoCopy() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    host.isGone = true
    await model.load()
    #expect(model.isGone && model.copy == nil)
    let next = TrackerModel(
      space: "work", slug: "pipeline", host: TrackerFixture(host.page, device: host.device))
    (next.host as? TrackerFixture)?.link = .unreachable
    await next.load()
    #expect(next.copy == nil)
  }

  @Test func aChangeElsewhereIsReadAndTheOpenQuestionStays() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    let row = try #require(model.copy?.row(alder))
    host.before = { host.change(alder, ["stage": .string("passed")]) }
    #expect(await model.save(.string("lead"), in: field("stage"), of: row) == .conflict)
    let question = model.conflicts(of: alder)
    let read = host.asked.count
    await model.follow()
    #expect(host.asked.count == read)
    host.change(lantern, ["stage": .string("meeting")])
    host.trackerNews["work/pipeline"] = 1
    await model.follow()
    #expect(model.copy?.row(lantern)?.data["stage"] == .string("meeting"))
    #expect(model.conflicts(of: alder) == question)
    host.change(lantern, ["stage": .string("lead")])
    host.jumps += 1
    await model.follow()
    #expect(model.copy?.row(lantern)?.data["stage"] == .string("lead"))
  }

  // MARK: What waits for a yes

  private func proposal(_ id: ProposalId, _ records: [RecordId]) -> ProposalRecord {
    ProposalRecord(
      id: id, kind: .trackerField, target: "work/pipeline",
      diff: "Alder Partners: stage\n- meeting\n+ passed\n  It says: “We will not go on.”",
      origin: .untrusted,
      source: .object(["records": .array(records.map(JSONValue.string))]), tainted: true,
      state: .open, createdAt: 1)
  }

  @Test func aChangeThatWaitsStandsInItsRowAndIsAnsweredThere() async throws {
    let host = TrackerRows.dealsHost()
    let model = try await opened(host)
    host.proposals = [proposal("prp_1", [alder]), proposal("prp_2", [lantern])]
    await model.readProposals()
    #expect(model.proposals(for: alder).map(\.id) == ["prp_1"])
    await model.decide(
      try #require(model.proposals(for: alder).first), for: alder, keeps: false)
    #expect(host.answers.map(\.id) == ["prp_1"] && host.answers.map(\.keeps) == [false])
    #expect(host.answers.map(\.records) == [[]])
    #expect(model.proposals(for: alder).isEmpty)
    host.purges += 1
    #expect(model.proposals(for: lantern).isEmpty)
  }

  // MARK: The ways in

  @Test func theSearchAndTheBotFindTheirTrackers() async throws {
    let host = TrackerRows.dealsHost()
    host.others = [("personal", "trips")]
    let trackers = TrackersModel(host: host)
    await trackers.load()
    #expect(trackers.found("pipe").trackers.map(\.name) == ["work/pipeline"])
    #expect(trackers.found("track").hasList && trackers.found("  ").isEmpty)
    // This Mac does not say who keeps them, so none stands under a bot. The search and the page of the owner have both.
    #expect(trackers.all(of: "poppy")?.isEmpty == true && trackers.all(of: nil)?.count == 2)
    host.writers = ["pipeline": ["poppy"], "trips": ["atlas"]]
    await trackers.load()
    #expect(trackers.all(of: "poppy")?.map(\.slug) == ["pipeline"])
  }

  @Test func aCardNamesItsSpace() throws {
    guard case .table(var table) = Samples.pipeline else { throw WrongBody() }
    table.space = "work"
    let action = try #require(
      TrackerTablePart.actions(Samples().card(.table(table)), CardStatus()).first)
    guard case .open(_, let parameters) = action.effect else { throw WrongBody() }
    #expect(parameters["space"] == "work")
  }

  /// Of a room often only the days are known.
  @Test func aTripOfRoomsAloneLeadsOnToo() throws {
    guard case .trip(var trip) = Samples.trip else { throw WrongBody() }
    trip.segments = [trip.segments[1]]
    let lisbon = JSONValue.string("Europe/Lisbon")
    trip.segments[0].start = .object(["local": .string("2027-05-03"), "timeZone": lisbon])
    trip.segments[0].end = .object(["local": .string("2027-05-07"), "timeZone": lisbon])
    #expect(!TripCardPart.actions(Samples().card(.trip(trip)), CardStatus()).isEmpty)
    #expect(!PlaceTime.isOfPlace(.string("2027-05-03")))
    #expect(
      !PlaceTime.isOfPlace(
        .object(["local": .string("2027-02-30"), "timeZone": lisbon])))
  }
}
