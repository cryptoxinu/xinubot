import Foundation
import XinuProtocol
import XinuSigning

/// Another key of the owner for everything in the vault (R-314): each version keeps its own key and its seal, and only
/// the lock around that key is made anew.
extension OwnerKey {
  /// The key inside is opened by its new lock before the old one may ever go.
  public func relock(_ lock: VaultLock, for next: OwnerKey) throws -> VaultNewLock {
    let header = VaultBox.header(
      installation: lock.installation, item: lock.item, version: lock.version, space: lock.space,
      kind: lock.kind, title: lock.title, fields: lock.fields, held: lock.held == true)
    let key = try VaultBox.unwrap(lock.owner, with: self, header)
    let wrap = try VaultBox.wrap(key, to: next.publicKey, header)
    guard try VaultBox.unwrap(wrap, with: next, header) == key else { throw VaultBroken() }
    return VaultNewLock(
      item: lock.item, version: lock.version, from: lock.owner.sealed, owner: wrap)
  }
}

extension VaultNewLock {
  /// The digest over all of them in their order, as `locksText` of the daemon writes them.
  public static func digest(_ locks: [VaultNewLock]) -> String {
    let lines = locks.map {
      "\($0.item) \($0.version) \($0.owner.key) \($0.owner.encapsulated) \($0.owner.sealed)"
    }
    return sha256Hex(lines.joined(separator: "\n"))
  }
}
