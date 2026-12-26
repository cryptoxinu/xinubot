import XinuProtocol
import XinuSecurity

/// Compares the log of the daemon with the last entry that this device saw. Every entry carries the hash of the one
/// before it, so an entry that is still the same proves all before it.
enum AuditCheck {
  /// A restore writes its entry at the end of what came back. So far from the new end it is looked for.
  static let restoreReach = 200

  /// `there` is the entry that now has the number of the one seen, or nil when it belongs to a talk that this device may
  /// not see. `restore` is the entry that a restore wrote. Nil when all is well.
  static func compare(
    seen: AuditHead?, head: AuditHead, there: AuditEntry?, isSameEpoch: Bool, restore: AuditEntry?
  ) -> AuditNote? {
    guard let seen else { return nil }
    let isShorter = head.n < seen.n
    let isOther = there.map { $0.n == seen.n && $0.hash != seen.hash } ?? false
    guard isShorter || isOther else { return nil }
    guard !isSameEpoch, let restore else { return .changed }
    return .restored(lost: max(0, seen.n - restore.n + 1))
  }
}
