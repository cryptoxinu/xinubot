#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  extension FakeDaemon {
    /// As `daemon/src/model-control/leaves.ts`.
    func answerLeaves(_ method: String, _ body: Data, _ device: DeviceId) throws -> Data {
      switch method {
      case "PUT":
        let fields = try read(JSONObject.self, body)
        guard case .planLeave(let signed) = try owner(fields, [.planLeave], device) else {
          throw refusal(.approvalMismatch)
        }
        try change(signed.account) { plan in
          guard plan.not == nil else { throw refusal(.conflict) }
          let name = leaves.routines.first { signed.work == .automation($0.work) }?.name
          let used = plan.leaves.first { $0.work == signed.work }?.usedToday ?? 0
          plan.leaves.removeAll { $0.work == signed.work }
          plan.leaves.append(
            ModelLeave(
              work: signed.work, name: name, turnsPerDay: signed.turnsPerDay, usedToday: used))
        }
      case "POST":
        let asked = try read(ModelLeaveLessRequest.self, body)
        try change(asked.account) { plan in
          guard let at = plan.leaves.firstIndex(where: { $0.work == asked.work }) else {
            if asked.turnsPerDay == 0 { return }
            throw refusal(.notFound)
          }
          guard asked.turnsPerDay <= plan.leaves[at].turnsPerDay else {
            throw refusal(.needsApproval)
          }
          plan.leaves[at].turnsPerDay = asked.turnsPerDay
          if asked.turnsPerDay == 0 { plan.leaves.remove(at: at) }
        }
      default: break
      }
      return try json(leaves)
    }

    private func change(
      _ account: AccountId, _ change: (inout ModelLeavePlan) throws -> Void
    ) throws {
      guard let at = leaves.plans.firstIndex(where: { $0.account == account }) else {
        throw refusal(.notFound)
      }
      var plan = leaves.plans[at]
      try change(&plan)
      leaves.plans[at] = plan
    }
  }

  extension ModelLeaveRoutine {
    fileprivate var work: PlanLeaveRoutine { PlanLeaveRoutine(bot: bot, slug: slug) }
  }
#endif
