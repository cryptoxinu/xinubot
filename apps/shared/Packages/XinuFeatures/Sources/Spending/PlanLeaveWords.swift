import Foundation
import XinuCards
import XinuProtocol

/// What the app says of work that may use a plan without being asked (R-718).
enum PlanLeaveWords {
  static func title(_ work: PlanLeaveWork, _ plan: String) -> String {
    guard let routine = work.routine else { return "Let work in the background use \(plan)" }
    return "Let “\(SpendingLimit.routine(routine.slug))” use \(plan)"
  }

  static func scope(_ work: PlanLeaveWork) -> String {
    guard let routine = work.routine else {
      return "Every routine, and other work that you did not just begin"
    }
    return "Only the routine “\(SpendingLimit.routine(routine.slug))”"
  }

  static func allow(_ turns: Int) -> String { "Allow \(times(turns)) a day" }
  static func amount(_ turns: Int) -> String {
    "Up to \(times(turns)). A run of a routine usually counts once"
  }
  static func times(_ turns: Int) -> String { turns == 1 ? "once" : "\(turns) times" }

  static func name(_ leave: ModelLeave) -> String {
    leave.work.routine.map { leave.name ?? SpendingLimit.routine($0.slug) }
      ?? "All work in the background"
  }

  static func used(_ leave: ModelLeave) -> String {
    if leave.usedToday > leave.turnsPerDay {
      return "\(leave.usedToday) used today. New limit \(leave.turnsPerDay)"
    }
    return "\(leave.usedToday) of \(leave.turnsPerDay) used today"
  }

  /// What becomes of the work when the share of the day is used up.
  static func after(_ plan: ModelLeavePlan, for work: PlanLeaveWork) -> String {
    guard let next = plan.fallbacks?.first(where: { $0.work == work })?.next else {
      return "The allowance renews each day."
    }
    return "When these turns run out, \(next) may take over."
  }

  /// How a share stands that is used up now.
  static func usedUp(_ plan: ModelLeavePlan, for work: PlanLeaveWork, until day: Date, now: Date)
    -> String
  {
    let next = plan.fallbacks?.first(where: { $0.work == work })?.next
    return next.map { "Used up for today. \($0) may take over." }
      ?? "Used up for today. The allowance renews at \(Words.moment(day, now: now))."
  }

  /// What is so after one tap on "Stop".
  static func stopped(_ leave: ModelLeave, of plan: ModelLeavePlan) -> String {
    let isCovered = leave.work.routine != nil && plan.leaves.contains { $0.work.routine == nil }
    if isCovered { return "“\(name(leave))” now counts with all the other work." }
    if leave.work.routine == nil && plan.leaves.contains(where: { $0.work.routine != nil }) {
      return "Only routines with their own allowances can still use \(plan.label)."
    }
    return leave.work.routine == nil
      ? "Work in the background no longer uses \(plan.label)."
      : "“\(name(leave))” no longer uses \(plan.label)."
  }

  /// Who it is good for, in place of a number that says nothing yet.
  static func goodFor(_ turns: Int) -> String {
    switch turns {
    case ...9: "For one or two routines a day"
    case ...39: "Enough for most routines"
    default: "For routines that run all day long"
    }
  }
}

extension PlanLeaveWork {
  /// Nil: all of it.
  var routine: PlanLeaveRoutine? {
    if case .automation(let routine) = self { routine } else { nil }
  }
  static var everything: Self { .all(PlanLeaveAll()) }

  var key: String { routine.map { "\($0.bot)/\($0.slug)" } ?? "all" }
  var json: JSONValue {
    guard let routine else { return .object(["kind": .string("all")]) }
    return .object([
      "kind": .string("automation"), "bot": .string(routine.bot), "slug": .string(routine.slug),
    ])
  }
}

extension ModelLeavePlan {
  func leave(_ work: PlanLeaveWork) -> ModelLeave? { leaves.first { $0.work == work } }
}

extension ModelLeavesAnswer {
  /// What has no share of its own at this plan yet.
  func open(at plan: ModelLeavePlan) -> [PlanLeaveWork] {
    let all =
      [PlanLeaveWork.everything]
      + routines.map { .automation(PlanLeaveRoutine(bot: $0.bot, slug: $0.slug)) }
    return all.filter { plan.leave($0) == nil }
  }

  func name(_ routine: PlanLeaveRoutine) -> String {
    routines.first { $0.bot == routine.bot && $0.slug == routine.slug }?.name
      ?? SpendingLimit.routine(routine.slug)
  }
}
