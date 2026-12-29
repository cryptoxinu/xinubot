import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// How much of a plan work in the background may use. More of it is signed, and less of it holds at once.
@MainActor @Observable
final class PlanLeaveFlow {
  @ObservationIgnored private let host: any PickerHost
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private var after: ActionEffect?
  private let account: AccountId
  /// The owner came to change what there is, so the sheet does not ask what it is for.
  let isChange: Bool
  private(set) var answer: ModelLeavesAnswer?
  private(set) var problem: String?
  private(set) var isBusy = false
  private(set) var isDone = false
  /// What it is for, and how many times a day.
  var work: PlanLeaveWork?
  var turns = 0

  init(_ account: AccountId, _ work: PlanLeaveWork? = nil, host: any PickerHost, stage: Stage) {
    (self.account, self.work, isChange) = (account, work, work != nil)
    (self.host, self.stage) = (host, stage)
  }

  var isLive: Bool { host.link.isLive }
  var plan: ModelLeavePlan? { answer?.plans.first { $0.account == account } }
  /// The leave that stands for what is picked.
  var current: ModelLeave? { work.flatMap { plan?.leave($0) } }
  var choices: [PlanLeaveWork] { plan.flatMap { answer?.open(at: $0) } ?? [] }

  /// A little, what is usual and a lot, and what there is now if it is none of these.
  var amounts: [Int] {
    let offered = [5, answer?.suggested ?? 20, 60] + [current?.turnsPerDay].compactMap(\.self)
    return Set(offered).sorted()
  }

  func name(_ work: PlanLeaveWork) -> String {
    work.routine.map { answer?.name($0) ?? $0.slug } ?? "All work in the background"
  }

  func title(_ plan: ModelLeavePlan) -> String {
    guard isChange, let work else { return "Let work in the background use \(plan.label)?" }
    return work.routine == nil
      ? "How often may work in the background use \(plan.label)?"
      : "How often may “\(name(work))” use \(plan.label)?"
  }

  private var isLess: Bool { current.map { turns < $0.turnsPerDay } ?? false }
  var act: String {
    isLess ? "Change to \(PlanLeaveWords.times(turns)) a day" : PlanLeaveWords.allow(turns)
  }
  var canSubmit: Bool {
    isLive && !isBusy && work != nil && turns > 0 && plan != nil && plan?.not == nil
      && turns != current?.turnsPerDay
  }

  /// The picks stay as the owner left them when the way to the Mac comes back.
  func load() async {
    do {
      answer = try await host.modelLeaves()
      problem = nil
    } catch is CancellationError { return } catch {
      problem = Words.problem(error)
      return
    }
    if work == nil { work = choices.first }
    if turns == 0 { turns = current?.turnsPerDay ?? answer?.suggested ?? 0 }
  }

  func submit() async {
    guard canSubmit, let plan, let work else { return }
    guard isLess else {
      let body = OwnerPlanLeave(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", account: account, work: work,
        turnsPerDay: turns)
      after = .sign(.planLeave(body, of: plan.label))
      isDone = true
      return
    }
    isBusy = true
    defer { isBusy = false }
    do {
      _ = try await host.now(.less(account, work, turns))
      stage.done = DoneLine("Up to \(PlanLeaveWords.times(turns)) a day from now on.")
      isDone = true
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func close() { isDone = true }

  /// The sheet is gone, and that of the signature can come.
  func closed() {
    guard let after else { return }
    self.after = nil
    Task { [stage] in await stage.perform(after, card: nil) }
  }
}

extension Mutation {
  /// Fewer turns of a plan, or with 0 none any more. That needs no signature.
  static func less(_ account: AccountId, _ work: PlanLeaveWork, _ turns: Int) -> Mutation {
    Mutation(
      kind: .other, route: "POST /models/leaves/less",
      body: [
        "account": .string(account), "work": work.json, "turnsPerDay": .integer(Int64(turns)),
      ])
  }
}
