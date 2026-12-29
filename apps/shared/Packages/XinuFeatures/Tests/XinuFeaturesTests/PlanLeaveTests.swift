import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

private let brief = PlanLeaveWork.automation(PlanLeaveRoutine(bot: "mara", slug: "morning-brief"))
private let all = PlanLeaveWork.everything

/// Work in the background that may use a plan of the owner's (R-718).
@MainActor @Suite struct PlanLeaveTests {
  private func opened(_ scene: PickerScene, _ work: PlanLeaveWork? = nil) async -> PlanLeaveFlow {
    let flow = PlanLeaveFlow("acc_openai", work, host: scene.workspace, stage: scene.stage)
    await flow.load()
    return flow
  }
  private func leaves(_ scene: PickerScene) async -> [ModelLeave] {
    await scene.demo.daemon.leaves.plans[0].leaves
  }

  @Test func oneRoutineIsAllowedWithASignature() async throws {
    let scene = try await PickerScene()
    let flow = await opened(scene)
    // All of it has its share already, so only the routines are left to pick.
    #expect(flow.choices.map(\.key) == ["mara/morning-brief", "poppy/watch-prices"])
    #expect(flow.work == brief && flow.turns == 20 && flow.amounts == [5, 20, 60])
    flow.turns = 5
    #expect(flow.act == "Allow 5 times a day")
    await flow.submit()
    #expect(flow.isDone && flow.problem == nil)
    #expect(await scene.asked("/models/leaves").isEmpty)
    flow.closed()
    try await eventually("the sheet of the signature") { scene.stage.signing != nil }
    let item = try #require(scene.stage.signing)
    guard case .planLeave(let body, let label) = item.request else {
      Issue.record("not the leave of a plan")
      return
    }
    #expect(label == "ChatGPT plan" && body.work == brief && body.turnsPerDay == 5)
    let model = SigningModel(item, workspace: scene.workspace) {}
    await model.load()
    #expect(model.account == "ChatGPT plan")
    try await scene.workspace.submit(.planLeave(body), reason: "Confirm")
    #expect(await leaves(scene).map(\.turnsPerDay) == [20, 5])
    #expect(await leaves(scene).last?.name == "Morning brief")
  }

  @Test func lessHoldsAtOnceAndMoreIsSigned() async throws {
    let scene = try await PickerScene()
    let less = await opened(scene, all)
    #expect(less.isChange && less.turns == 20 && !less.canSubmit)
    less.turns = 5
    #expect(less.act == "Change to 5 times a day")
    await less.submit()
    #expect(less.isDone && scene.stage.done?.words == "Up to 5 times a day from now on.")
    less.closed()
    #expect(await leaves(scene).map(\.turnsPerDay) == [5])
    #expect(await leaves(scene).map(\.usedToday) == [6])
    let more = await opened(scene, all)
    more.turns = 60
    #expect(more.act == "Allow 60 times a day")
    await more.submit()
    more.closed()
    try await eventually("the sheet of the signature") { scene.stage.signing != nil }
    #expect(await leaves(scene).map(\.turnsPerDay) == [5])
  }

  /// What the owner set elsewhere stands among the amounts, though the sheet would not offer it.
  @Test func theAmountOfNowIsOneOfThem() async throws {
    let scene = try await PickerScene()
    await scene.demo.daemon.turn { $0.leaves.plans[0].leaves[0].turnsPerDay = 12 }
    #expect(await opened(scene, all).amounts == [5, 12, 20, 60])
  }

  @Test func aPlanThatCannotBeUsedIsNotAllowed() async throws {
    let scene = try await PickerScene()
    await scene.demo.daemon.turn { $0.leaves.plans[0].not = "This sign-in is paused" }
    let flow = await opened(scene, all)
    flow.turns = 5
    #expect(!flow.canSubmit)
    await flow.submit()
    #expect(!flow.isDone)
  }

  @Test func oneTapStopsIt() async throws {
    let scene = try await PickerScene()
    _ = try await scene.workspace.now(.less("acc_openai", all, 0))
    #expect(await leaves(scene).isEmpty)
    // A second tap on a page that is old changes nothing.
    _ = try await scene.workspace.now(.less("acc_openai", all, 0))
    let flow = await opened(scene)
    #expect(flow.work == all && flow.turns == 20)
  }

  @Test func theWordsSayWhatHappensNext() {
    let share = ModelLeave(work: brief, name: "The brief", turnsPerDay: 5, usedToday: 7)
    let whole = ModelLeave(work: all, turnsPerDay: 20, usedToday: 0)
    var plan = ModelLeavePlan(account: "acc_1", label: "Claude plan", says: "", leaves: [share])
    #expect(PlanLeaveWords.used(share) == "7 used today. New limit 5")
    #expect(PlanLeaveWords.stopped(share, of: plan) == "“The brief” no longer uses Claude plan.")
    #expect(PlanLeaveWords.after(plan, for: brief) == "The allowance renews each day.")
    let now = Date(timeIntervalSince1970: 1_798_553_540)
    #expect(
      PlanLeaveWords.usedUp(plan, for: brief, until: now, now: now)
        == "Used up for today. The allowance renews at \(Words.moment(now, now: now)).")
    plan.leaves = [whole, share]
    plan.fallbacks = [
      ModelLeaveFallback(work: brief, next: "Haiku 5.5 with a paid key"),
      ModelLeaveFallback(work: all, next: "Another plan"),
    ]
    #expect(PlanLeaveWords.stopped(whole, of: plan).contains("own allowances"))
    // The routine does not end with its own share: the wider one covers it.
    #expect(
      PlanLeaveWords.stopped(share, of: plan) == "“The brief” now counts with all the other work.")
    #expect(
      PlanLeaveWords.after(plan, for: brief)
        == "When these turns run out, Haiku 5.5 with a paid key may take over.")
    #expect(PlanLeaveWords.after(plan, for: all).contains("Another plan"))
    #expect(PlanLeaveWords.usedUp(plan, for: brief, until: now, now: now).contains("paid key"))
  }

  @Test func theRouteOfTheSheetSaysWhatItIsFor() {
    for work in [all, brief] {
      #expect(PlanLeaveSurface.work(PlanLeaveSurface.route("acc_1", work).parameters) == work)
    }
    #expect(PlanLeaveSurface.work(PlanLeaveSurface.route("acc_1").parameters) == nil)
  }

  // MARK: Pictures

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ view: some View) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), LookSizes.name(name, size), size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func sheet(_ flow: PlanLeaveFlow) -> some View {
    let parts = PlanLeaveParts(flow: flow)
    return VStack(spacing: Space.m) {
      parts.words
      VStack(spacing: Space.ten) { parts.buttons }.padding(.top, Space.page)
    }
    .padding(.horizontal, Space.page)
  }

  /// One with a share for all and one for a routine that is used up, one that nothing may use, and one that cannot be.
  @Test(arguments: LookSizes.all) func thePlans(size: DynamicTypeSize) {
    let now = Date(timeIntervalSince1970: 1_798_553_540)
    let answer = ModelLeavesAnswer(
      plans: [
        ModelLeavePlan(
          account: "acc_1", label: "Claude plan", says: "",
          fallbacks: [ModelLeaveFallback(work: brief, next: "Haiku 5.5 with a paid key")],
          leaves: [
            ModelLeave(work: all, turnsPerDay: 20, usedToday: 6),
            ModelLeave(work: brief, name: "Morning brief", turnsPerDay: 5, usedToday: 5),
          ]),
        ModelLeavePlan(
          account: "acc_2", label: "ChatGPT plan", says: "", leaves: []),
        ModelLeavePlan(
          account: "acc_3", label: "Another plan", says: "",
          not: "First say at this sign-in that its paid extra use is off", leaves: []),
      ],
      routines: [
        ModelLeaveRoutine(bot: "mara", slug: "morning-brief", name: "Morning brief"),
        ModelLeaveRoutine(bot: "poppy", slug: "watch-prices", name: "Watch prices"),
      ], suggested: 20, newDayAt: now.addingTimeInterval(3_600).millis)
    expectAlike(
      "plans", size,
      VStack(alignment: .leading, spacing: Space.ten) {
        PlanLeavesList(answer: answer, now: now, isBusy: false, open: { _ in }, stop: { _, _ in })
      }
      .padding(.horizontal, Space.l))
  }

  @Test(arguments: LookSizes.all) func theSheet(size: DynamicTypeSize) async throws {
    let scene = try await PickerScene()
    await scene.demo.daemon.turn { $0.leaves.plans[0].leaves = [] }
    expectAlike("plan-leave", size, sheet(await opened(scene)))
  }

  @Test func theSheetOfAChange() async throws {
    let scene = try await PickerScene()
    let flow = await opened(scene, all)
    flow.turns = 60
    expectAlike("plan-leave-change", .large, sheet(flow))
  }

  @Test(arguments: LookSizes.all) func whatIsSigned(size: DynamicTypeSize) async throws {
    let scene = try await PickerScene()
    let body = OwnerPlanLeave(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: "acc_openai", work: all,
      turnsPerDay: 20)
    let item = SigningItem(request: .planLeave(body, of: "ChatGPT plan"), card: nil)
    let model = SigningModel(item, workspace: scene.workspace) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    expectAlike(
      "plan-leave-signed", size,
      VStack(alignment: .leading, spacing: 0) {
        SealLine(words: "Xinu Bot", now: scene.workspace.now)
        SigningPage(model: model, stage: scene.stage, workspace: scene.workspace, bots: [])
        SigningFoot(model: model, isLive: scene.workspace.link.isLive, turn: { _ in }, toEnd: {})
      }
      .padding(.horizontal, Space.page))
  }
}
