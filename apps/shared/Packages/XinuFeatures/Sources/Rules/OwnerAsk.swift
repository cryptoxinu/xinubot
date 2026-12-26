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

  static func policy(_ staged: PolicyPendingAnswer) -> OwnerBody {
    policy(staged.pendingId, staged.diffDigest, staged.policyVersion, staged.automations)
  }

  /// A folder is signed with its own words, everything else with the change itself. Nil for a permission, which has a
  /// sheet of its own.
  static func confirm(_ change: WaitingChanges.Change, version: Int) -> OwnerBody? {
    if change.grant != nil { return nil }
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

  /// What the signing sheet gets for a change that waits.
  static func request(_ change: WaitingChanges.Change, version: Int) -> SigningRequest? {
    if let grant = change.permission { return .grant(grant, change: change.pendingId) }
    return confirm(change, version: version).map(SigningRequest.owner)
  }

  /// Asks for a folder or a permission, and gives what the owner has to sign for it.
  static func share(_ item: JSONObject, _ workspace: Workspace) async throws
    -> (change: ProposalId, request: SigningRequest)
  {
    let answer = try await workspace.stage([.object(item)])
    let rules: WaitingChanges = try await workspace.load("/policy")
    guard let change = rules.pending.first(where: { $0.pendingId == answer.pendingId }),
      let request = request(change, version: rules.policyVersion)
    else { throw DaemonError.unreadable }
    return (answer.pendingId, request)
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
