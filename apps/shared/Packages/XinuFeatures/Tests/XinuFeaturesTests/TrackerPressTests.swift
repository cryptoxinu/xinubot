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
  }
#endif
