import XinuCards
import XinuProtocol
import XinuSync

/// What the owner asks for and signs. Who signs, when and in which epoch is filled in at the signature.
enum OwnerAsk {
  static func limit(_ key: String, _ micro: Int) -> OwnerBody { .limit(amount(key, micro)) }

  /// One amount speaks for itself, and several stand on one sheet.
  static func limits(_ all: [(key: String, micro: Int)], ofRun run: RunId? = nil) -> SigningRequest
  {
    let amounts = all.map { limit in
      var one = amount(limit.key, limit.micro)
      if limit.key == SpendingLimit.task.key { one.runId = run }
      return one
    }
    return amounts.count == 1 ? .owner(.limit(amounts[0])) : .limits(amounts)
  }

  private static func amount(_ key: String, _ micro: Int) -> OwnerLimit {
    OwnerLimit(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", limit: key, ceilingMicro: micro)
  }

  static let resume = OwnerBody.resume(
    OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: ""))
  /// "Do not restart it": a pause of the owner's own, or of an empty battery, stays.
  static let noRestart = OwnerBody.resume(
    OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", only: "restart"))

  static func policy(_ staged: PolicyPendingAnswer) -> OwnerBody {
    policy(staged.pendingId, staged.diffDigest, staged.policyVersion, staged.automations)
  }

  /// A folder is signed with its own words, everything else with the change itself.
  static func confirm(_ change: WaitingChanges.Change, version: Int) -> OwnerBody {
    guard let folder = change.folder else {
      return policy(
        change.pendingId, change.diffDigest, change.policyVersion ?? version, change.automations)
    }
    return .folder(
      OwnerFolder(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", folderId: folder.folderId,
        path: folder.path, access: folder.access == "write" ? .write : .read, space: folder.space,
        copiedBy: folder.copiedBy))
  }

  /// Asks for a folder, and gives what the owner has to sign for it.
  static func folder(_ item: JSONObject, _ workspace: Workspace) async throws
    -> (change: ProposalId, body: OwnerBody)
  {
    let answer = try await workspace.stage([.object(item)])
    let rules: WaitingChanges = try await workspace.load("/policy")
    guard let change = rules.pending.first(where: { $0.pendingId == answer.pendingId }) else {
      throw DaemonError.unreadable
    }
    return (answer.pendingId, confirm(change, version: rules.policyVersion))
  }

  private static func policy(
    _ id: String, _ digest: String, _ version: Int, _ automations: [AutomationRef]?
  ) -> OwnerBody {
    .policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: id, diffDigest: digest,
        policyVersion: version, automations: automations))
  }
}
