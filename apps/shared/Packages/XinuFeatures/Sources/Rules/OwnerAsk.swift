import XinuProtocol
import XinuSync

/// What the owner asks for and signs. Who signs, when and in which epoch is filled in at the signature.
enum OwnerAsk {
  static func limit(_ key: String, _ micro: Int) -> OwnerBody {
    .limit(
      OwnerLimit(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", limit: key, ceilingMicro: micro))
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
        path: folder.path, access: folder.access == "write" ? .write : .read, space: folder.space))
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
