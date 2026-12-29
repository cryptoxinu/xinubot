#if os(macOS)
  import AppKit
  import SwiftUI
  import Testing
  import XinuCards
  import XinuCardsTesting
  import XinuDemo
  import XinuProtocol
  import XinuStore

  @testable import XinuFeatures
  @testable import XinuSync

  /// The pages of the trackers as they are registered, over the demo: each button is there and does what it says.
  @MainActor @Suite(.serialized) struct TrackerPressTests {
    private let record = Samples.records[0]

    private func opened() async throws -> (workspace: Workspace, stage: Stage) {
      let (_, workspace) = try await open(.tracker)
      return (workspace, Stage(host: workspace, catalog: Catalog(registrations)))
    }

    private func page(_ surface: String, _ parameters: [String: String], _ stage: Stage) throws
      -> PageWindow
    {
      let route = SurfaceRoute(surface: surface, parameters: parameters)
      return PageWindow(try #require(stage.catalog.screen(route, stage)))
    }

    private func press(_ id: String, on page: PageWindow) async throws {
      try await eventually("\(id) can be pressed") {
        page.find(id)?.isAccessibilityEnabled() == true
      }
      #expect(try #require(page.find(id)).accessibilityPerformPress(), "\(id)")
    }

    private func stageOf(_ model: TrackerModel) -> JSONValue? {
      model.copy?.row(record)?.data["stage"]
    }

    private var row: [String: String] {
      ["space": "personal", "slug": "pipeline", "record": record]
    }

    @Test func aValueIsChangedAndTakenBackOnThePages() async throws {
      let (_, stage) = try await opened()
      let model = try #require(TrackerModel.on(stage, space: "personal", slug: "pipeline"))
      let page = try self.page(TrackerRowSurface.id, row, stage)
      try await press("tracker.field.stage", on: page)
      try await press("tracker.answer.Passed", on: page)
      try await press("tracker.save", on: page)
      try await eventually("it is saved") { stageOf(model) == .string("Passed") }
      try await eventually("the question is gone") { page.find("tracker.question") == nil }

      try await press("tracker.changes", on: page)
      try await eventually("the history is asked for") { stage.surface != nil }
      let route = try #require(stage.surface)
      let changes = PageWindow(try #require(stage.catalog.screen(route, stage)))
      try await press("record.undo", on: changes)
      try await eventually("the row is as before") { stageOf(model) == .string("Meeting") }
      #expect(stage.problem == nil)
    }

    @Test func bothValuesStandOnThePageAndTheOwnersIsTaken() async throws {
      let (workspace, stage) = try await opened()
      let model = try #require(TrackerModel.on(stage, space: "personal", slug: "pipeline"))
      let page = try self.page(TrackerRowSurface.id, row, stage)
      try await press("tracker.field.stage", on: page)
      try await press("tracker.answer.Lead", on: page)
      let op: JSONObject = [
        "type": .string("upsert"), "recordId": .string(record), "rev": .integer(2),
        "values": .object(["stage": .string("Passed")]),
      ]
      _ = try await workspace.now(
        Mutation(
          kind: .other, route: "POST /trackers/personal/pipeline/records",
          body: ["op": .object(op)]))
      // The page has read the newer row, and the question is still that of the row as it was.
      try await eventually("the news came") { stageOf(model) == .string("Passed") }
      #expect(page.find("tracker.question") != nil)
      try await press("tracker.save", on: page)
      try await eventually("both are there") {
        page.find("tracker.conflict.yours.stage") != nil
          && page.find("tracker.conflict.now.stage") != nil
      }
      #expect(stageOf(model) == .string("Passed"))
      try await press("tracker.conflict.mine.stage", on: page)
      try await eventually("the owner's is there") { stageOf(model) == .string("Lead") }
      try await eventually("nothing is asked any more") {
        page.find("tracker.conflict.stage") == nil
      }
    }

    @Test func aWholeTripSaysItsTimesAndLeadsToItsParts() async throws {
      let (_, stage) = try await opened()
      let model = try #require(TrackerModel.on(stage, space: "personal", slug: "trips"))
      await model.load()
      let heard = Heard(
        TripsPage(model: model, stage: stage, trip: "Lisbon in May").frame(height: 1_400)
      ).words.joined(separator: "\n")
      #expect(heard.contains("New York time") && heard.contains("Lisbon time"))
      // It leaves at 21:30 in New York and lands at 9:30 in Lisbon, five hours ahead.
      #expect(heard.contains("7") && heard.contains("on the way"))
      #expect(TripKit.lines(TripPart(Samples.journey.rows[0])).contains { $0.hasPrefix("7") })
      #expect(heard.contains("No room for the night in Lisbon"))
      #expect(!heard.contains("Next."))
    }

    @Test func theListLeadsToEveryTracker() async throws {
      let (_, stage) = try await opened()
      let page = try self.page(TrackersSurface.id, [:], stage)
      try await eventually("both are listed") {
        page.find("tracker.personal/pipeline") != nil && page.find("tracker.personal/trips") != nil
      }
    }

    /// Only its name is known, and another one of that name can be the one that is meant.
    @Test func withoutASpaceTheOwnerIsAsked() async throws {
      let (_, stage) = try await opened()
      let page = try self.page(TrackerSurface.id, ["slug": "pipeline"], stage)
      try await press("tracker.space.personal", on: page)
      try await eventually("the table is there") { page.find("tracker.search") != nil }
    }

    // MARK: What the second audit found (CHANGES 1379)

    private let alder = TrackerRows.id(1)

    private func overFixture(_ host: TrackerFixture) async throws -> (TrackerModel, Stage) {
      let model = TrackerModel(space: "work", slug: "pipeline", host: host)
      await model.load()
      return (model, Stage(host: HarnessHost(), catalog: Catalog(registrations)))
    }

    /// The answer to one conflict leaves what the owner is writing in another field, and that raises no new question.
    @Test func whatIsBeingWrittenOutlivesTheAnswerToAConflict() async throws {
      let host = TrackerRows.dealsHost()
      let (model, stage) = try await overFixture(host)
      let fields = TrackerRows.dealFields
      let row = try #require(model.copy?.row(alder))
      host.before = { host.change(alder, ["stage": .string("passed")]) }
      #expect(await model.save(.string("lead"), in: fields[1], of: row) == .conflict)
      let newer = try #require(model.copy?.row(alder))
      var asked = TrackerAsked(field: fields[0], row: newer, purges: host.purges)
      asked.text = "Alder & Sons"
      let page = PageWindow(
        TrackerRowPage(model: model, record: alder, stage: stage, asked: asked))
      try await press("tracker.conflict.mine.stage", on: page)
      try await eventually("the conflict is answered") {
        model.conflicts(of: alder).isEmpty && !model.isSaving && stage.done != nil
      }
      #expect(page.find("tracker.question") != nil)
      try await press("tracker.save", on: page)
      try await eventually("the name is saved") {
        host.page.rows[0].data["firm"] == .string("Alder & Sons")
      }
      #expect(host.page.rows[0].data["stage"] == .string("lead"))
      #expect(model.conflicts(of: alder).isEmpty)
      try await eventually("the question is gone") { page.find("tracker.question") == nil }
    }

    @Test func keepOnARowKeepsThatRow() async throws {
      let host = TrackerRows.dealsHost()
      host.proposals = [TrackerAuditTests.both()]
      let (model, stage) = try await overFixture(host)
      let page = PageWindow(TrackerRowPage(model: model, record: alder, stage: stage))
      try await press("tracker.waiting.keep", on: page)
      try await eventually("it is answered") { !host.answers.isEmpty }
      #expect(host.answers.map(\.records) == [[alder]])
      #expect(host.proposals.count == 1)
    }

    /// An older Mac answers only the whole, so the page of one row does not offer it.
    @Test func aWholeOverSeveralRowsIsNotKeptOnOneOfThem() async throws {
      let host = TrackerRows.dealsHost()
      host.proposals = [TrackerAuditTests.both(rows: false)]
      let (model, stage) = try await overFixture(host)
      let page = PageWindow(TrackerRowPage(model: model, record: alder, stage: stage))
      try await eventually("it is said") { page.find("tracker.waiting.several") != nil }
      #expect(page.find("tracker.waiting.keep") == nil)
      #expect(page.find("tracker.waiting.decline") == nil)
    }

    /// The names came along when the sheet was opened.
    @Test func aRemovalTakesTheNamesFromTheOpenSheet() async throws {
      let (demo, workspace) = try await open(.tracker)
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      let page = Heard(
        RecordChangesScreen(
          rows: [
            RecordRow(id: Samples.records[0], name: "Gone for good"),
            RecordRow(id: Samples.records[1], name: "Another one"),
          ], stage: stage))
      try await eventually("both are listed") { page.words.contains { $0.contains("Gone for") } }
      let purge = XinuProtocol.PurgeApplied(
        n: 1, tombstoneId: "tmb_1", refs: ["rec_gone"], seqs: [],
        proof: Proof(keyId: "key", sig: "sig"))
      await demo.daemon.append(.purgeApplied(purge), in: nil)
      try await eventually("the names are gone") {
        !page.words.contains { $0.contains("Gone for") || $0.contains("Another one") }
      }
      #expect(page.words.contains { $0.contains("A row") })
    }

    /// Return opens what stands first in the search of the Mac, also when that is a tracker.
    @Test(arguments: ["trackers", "trips"])
    func returnOpensTheTrackerThatWasFound(words: String) async throws {
      let (workspace, stage) = try await opened()
      let trackers = try #require(TrackersModel.on(stage))
      await trackers.load()
      let found = trackers.found(words)
      let route =
        found.hasList
        ? TrackersSurface.route() : TrackerPlaces.route(try #require(found.trackers.first))
      let desk = Desk()
      desk.stage = stage
      desk.search()
      let page = PageWindow(
        Sidebar(model: RosterModel(workspace: workspace), stage: stage, desk: desk),
        width: 300, height: 700)
      let window = try #require(page.root?.window)
      func field(in view: NSView?) -> NSTextField? {
        (view as? NSTextField) ?? view?.subviews.lazy.compactMap { field(in: $0) }.first
      }
      try await eventually("the search can be typed in") { field(in: page.root) != nil }
      let search = try #require(field(in: page.root))
      window.makeFirstResponder(search)
      let editor = try #require(search.currentEditor() as? NSTextView)
      editor.insertText(words, replacementRange: NSRange(location: 0, length: 0))
      let row = found.hasList ? "found.trackers" : "found.tracker.personal/trips"
      try await eventually("it is found") { page.find(row) != nil }
      editor.doCommand(by: #selector(NSResponder.insertNewline(_:)))
      try await eventually("it is open") { desk.spot == .page(.surface(route)) }
      #expect(!desk.isSearching)
    }
  }
#endif
