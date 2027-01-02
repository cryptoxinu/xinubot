import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The plans of the owner, and how much of them work in the background may use. Part of the page of the models.
struct PlanLeavesList: View {
  let answer: ModelLeavesAnswer
  let now: Date
  /// One is on its way to the Mac.
  let isBusy: Bool
  let open: (SurfaceRoute) -> Void
  let stop: (ModelLeavePlan, ModelLeave) -> Void

  var body: some View {
    ForEach(answer.plans, id: \.account) { plan in card(plan) }
  }

  private func card(_ plan: ModelLeavePlan) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text(verbatim: plan.label).exactly(),
        line: plan.leaves.isEmpty ? Text("Answers only when you write") : nil)
      ForEach(plan.leaves, id: \.work.key) { leave in share(leave, of: plan) }
      if let not = plan.not {
        note("\(not).")
      } else {
        acts(plan)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("leave.\(plan.account)")
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).exactly().font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func share(_ leave: ModelLeave, of plan: ModelLeavePlan) -> some View {
    let id = "leave.\(plan.account).\(leave.work.key)"
    let isUsedUp = leave.usedToday >= leave.turnsPerDay
    return VStack(alignment: .leading, spacing: Space.s) {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: PlanLeaveWords.name(leave)).exactly().font(Letters.message.medium)
          .foregroundStyle(Tint.ink)
        ProgressBar(Double(leave.usedToday) / Double(max(1, leave.turnsPerDay)))
          .accessibilityHidden(true)
        Text(verbatim: PlanLeaveWords.used(leave)).font(Letters.second)
          .foregroundStyle(Tint.text2)
        if isUsedUp, plan.not == nil {
          Text(
            verbatim: PlanLeaveWords.usedUp(
              plan, for: leave.work, until: Date(millis: answer.newDayAt), now: now)
          )
          .exactly().font(Letters.second.medium).foregroundStyle(Tint.ink)
        } else if plan.not == nil {
          note(PlanLeaveWords.after(plan, for: leave.work))
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityElement(children: .combine)
      ActRow {
        if plan.not == nil {
          QuietAction(to: Text("Change"), id: "\(id).change") {
            open(PlanLeaveSurface.route(plan.account, leave.work))
          }
          .accessibilityLabel(Text(verbatim: "Change: \(PlanLeaveWords.name(leave))"))
        }
        QuietAction(.stop, id: "\(id).stop") { stop(plan, leave) }.disabled(isBusy)
          .accessibilityLabel(Text(verbatim: "Stop: \(PlanLeaveWords.name(leave))"))
      }
      .frame(minHeight: Size.touch)
    }
  }

  @ViewBuilder private func acts(_ plan: ModelLeavePlan) -> some View {
    let id = "leave.\(plan.account).allow"
    if plan.leaves.isEmpty {
      Pill("Let routines use it", .pale, id: id) { open(PlanLeaveSurface.route(plan.account)) }
    } else if !answer.open(at: plan).isEmpty {
      let hasAll = plan.leave(.everything) != nil
      QuietAction(
        .add, words: hasAll ? "Give one routine its own amount" : "Allow more work", id: id
      ) { open(PlanLeaveSurface.route(plan.account)) }
    }
  }
}

/// The sheet in which the owner says what may use a plan, and how often.
enum PlanLeaveSurface: Surface {
  nonisolated static let id = "plan_leave"

  /// Without `work` the sheet asks what it is for.
  nonisolated static func route(_ account: AccountId, _ work: PlanLeaveWork? = nil) -> SurfaceRoute
  {
    var parameters = ["account": account]
    switch work {
    case .all?: parameters["work"] = "all"
    case .automation(let routine)?:
      (parameters["bot"], parameters["slug"]) = (routine.bot, routine.slug)
    case nil: break
    }
    return SurfaceRoute(surface: id, parameters: parameters)
  }

  nonisolated static func work(_ parameters: [String: String]) -> PlanLeaveWork? {
    if let bot = parameters["bot"], let slug = parameters["slug"] {
      return .automation(PlanLeaveRoutine(bot: bot, slug: slug))
    }
    return parameters["work"] == "all" ? .all(PlanLeaveAll()) : nil
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any PickerHost, let account = parameters["account"] {
      PlanLeaveSheet(PlanLeaveFlow(account, work(parameters), host: host, stage: context.stage))
    }
  }
}

struct PlanLeaveSheet: View {
  @State private var flow: PlanLeaveFlow
  @Environment(\.dismiss) private var dismiss

  init(_ flow: PlanLeaveFlow) { _flow = State(initialValue: flow) }

  var body: some View {
    let parts = PlanLeaveParts(flow: flow)
    AskSheet {
      parts.words
    } buttons: {
      parts.buttons
    }
    .disabled(flow.isBusy)
    .task(id: flow.isLive) { await flow.load() }
    .onChange(of: flow.isDone) { _, isDone in if isDone { dismiss() } }
    .onDisappear { flow.closed() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("plan_leave.sheet")
  }
}

/// What stands in the sheet and what stands at its foot. A picture of it needs no sheet.
@MainActor
struct PlanLeaveParts {
  let flow: PlanLeaveFlow

  @ViewBuilder var words: some View {
    if let plan = flow.plan, let work = flow.work {
      HeroWords(
        title: Text(verbatim: flow.title(plan)).exactly(),
        line: flow.isChange ? nil : Text(verbatim: plan.says).exactly())
      if !flow.isChange, flow.choices.count > 1 {
        VStack(spacing: 0) {
          ForEach(flow.choices, id: \.key) { choice in
            AnswerRow(
              Text(verbatim: flow.name(choice)).exactly(),
              line: choice.routine == nil
                ? Text("Every routine, and other work that you did not just begin") : nil,
              isPicked: choice == work, id: "plan_leave.work.\(choice.key)"
            ) { flow.work = choice }
          }
        }
        Hairline()
      }
      VStack(spacing: 0) {
        ForEach(flow.amounts, id: \.self) { turns in
          AnswerRow(
            Text(verbatim: "Up to \(PlanLeaveWords.times(turns)) a day"),
            line: Text(
              verbatim: turns == flow.current?.turnsPerDay
                ? "As it is now" : PlanLeaveWords.goodFor(turns)),
            isPicked: turns == flow.turns, id: "plan_leave.turns.\(turns)"
          ) { flow.turns = turns }
        }
      }
      Say(
        "A run of a routine usually counts once. \(PlanLeaveWords.after(plan, for: work))",
        font: Letters.second)
      if let not = plan.not { Say("\(not).", colour: Tint.ink) }
    } else if flow.answer != nil {
      Say("This plan can no longer be allowed here.", colour: Tint.ink)
    } else {
      Avatar(.app, state: flow.problem == nil ? .working : .asleep, size: Size.Avatar.sheet)
      if flow.problem == nil { Say("One moment", colour: Tint.ink) }
    }
    if let problem = flow.problem {
      Say(problem, font: Letters.second, colour: Tint.danger)
        .accessibilityIdentifier("plan_leave.problem")
    }
  }

  @ViewBuilder var buttons: some View {
    if flow.plan != nil {
      BigPill(flow.act, id: "plan_leave.allow") { await flow.submit() }
        .disabled(!flow.canSubmit)
    }
    WordButton("Cancel", id: "plan_leave.cancel") { flow.close() }
  }
}
