#if os(macOS)
  import AppKit
  import SwiftUI
  import Testing
  import XinuCards
  import XinuCardsTesting
  import XinuProtocol
  import XinuSync

  @testable import XinuFeatures

  /// What the pages offer is on them and does what it says. A picture alone does not show that (CHANGES 1319).
  @MainActor @Suite(.serialized) struct WorkPressTests {
    private func opened() throws -> (host: HarnessHost, stage: Stage) {
      let host = HarnessHost()
      host.answers["/automations"] = try JSONEncoder().encode(Samples.routines())
      for state in TaskBoardModel.states {
        host.answers[ReadPath.path("/tasks", ["state": state.rawValue])] = try JSONEncoder()
          .encode(TasksPage(tasks: Samples.board().filter { $0.state == state }))
      }
      return (host, Stage(host: host, catalog: Catalog(registrations)))
    }

    /// Every part of the sentence is on the page, in its order.
    @Test func theSentenceStandsOnThePage() async throws {
      let (_, stage) = try opened()
      let model = RoutineModel(bot: "poppy", slug: "letters", stage: stage)
      await model.load()
      let draft = try #require(model.draft)
      let heard = Heard(RoutinePage(model).frame(height: 1_400)).words
      var rest = heard[...]
      for piece in draft.sentence() {
        let said =
          switch piece {
          case .words(let words), .pill(_, let words): words
          }
        guard let place = rest.firstIndex(where: { $0.contains(said) }) else {
          Issue.record("“\(said)” is missing, or stands in another place: \(heard)")
          return
        }
        rest = rest[(place + 1)...]
      }
    }

    @Test func theTicksSayWhichOnesAreSigned() async throws {
      let (_, stage) = try opened()
      let model = RoutinesModel(bot: nil, stage: stage)
      await model.load()
      let page = PageWindow(RoutinesPage(model))
      for slug in ["letters", "news", "rent", "shop"] {
        #expect(page.find("routines.pick.\(slug)") != nil, "\(slug) has no tick")
      }
      #expect(page.find("routines.pick.plants") == nil, "it waits for nothing")
      #expect(try #require(page.find("routines.pick.news")).accessibilityPerformPress())
      try await eventually("the tick is gone") { model.picked.count == 3 }
      #expect(stage.signing == nil, "a tick signs nothing")
      #expect(try #require(page.find("routines.approve")).accessibilityPerformPress())
      try await eventually("the sheet is asked for") { stage.signing != nil }
      guard case .owner(.automation(let body))? = stage.signing?.request else {
        Issue.record("it asks for something else")
        return
      }
      #expect(Set(body.items.map(\.slug)) == ["letters", "rent", "shop"])
    }

    /// Stop asks first, and then ends the one whose row it was on.
    @Test func stopAsksAndThenStops() async throws {
      let (host, stage) = try opened()
      let model = TaskBoardModel(bot: nil, stage: stage)
      await model.load()
      let page = PageWindow(TaskBoardPage(model))
      #expect(page.find("tasks.stop.tsk_2") != nil)
      #expect(page.find("tasks.stop.tsk_3") == nil, "it is done")
      #expect(try #require(page.find("tasks.stop.tsk_1")).accessibilityPerformPress())
      try await eventually("the question is there") { page.answer("Stop") != nil }
      #expect(host.tries == 0, "nothing ends without the answer")
      // While the question comes up its buttons take no press.
      try await eventually("the question takes the answer") {
        page.answer("Stop")?.accessibilityPerformPress() == true || !host.sentNow.isEmpty
      }
      try await eventually("the Mac was told") { !host.sentNow.isEmpty }
      #expect(host.sentNow.map(\.route) == ["POST /tasks/tsk_1/cancel"])
    }

    @Test func runNowIsOnThePageAndStarts() async throws {
      let (host, stage) = try opened()
      let model = RoutineModel(bot: "poppy", slug: "shop", stage: stage)
      await model.load()
      let page = PageWindow(RoutinePage(model))
      #expect(try #require(page.find("routine.start")).accessibilityPerformPress())
      try await eventually("the Mac was told") { !host.sentNow.isEmpty }
      #expect(host.sentNow.map(\.route) == ["POST /automations/poppy/shop/run"])
    }

    /// Of a copy the page keeps its words, and none of its buttons does anything.
    @Test func aCopyHasButtonsThatRest() async throws {
      let (first, before) = try opened()
      await RoutinesModel(bot: nil, stage: before).load()
      await TaskBoardModel(bot: nil, stage: before).load()
      let (host, stage) = try opened()
      (host.lists, host.link) = (first.lists, .unreachable)
      host.failure = TransportError.unreachable
      let (routines, tasks) = (
        RoutinesModel(bot: nil, stage: stage), TaskBoardModel(bot: nil, stage: stage)
      )
      await routines.load()
      await tasks.load()
      let list = PageWindow(RoutinesPage(routines))
      let board = PageWindow(TaskBoardPage(tasks))
      for page in [list, board] { #expect(page.find("out_of_reach") != nil) }
      let approve = try #require(list.find("routines.approve"))
      let stop = try #require(board.find("tasks.stop.tsk_1"))
      #expect(!approve.isAccessibilityEnabled() && !stop.isAccessibilityEnabled())
    }
  }
#endif
