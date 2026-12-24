import CryptoKit
import Foundation
import LocalAuthentication
import Security

public enum Access: String, CaseIterable, Sendable {
  case afterFirstUnlock, whenUnlocked

  var value: CFString {
    switch self {
    case .afterFirstUnlock: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    case .whenUnlocked: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    }
  }
}

public enum Enclave {
  public static func control(_ access: Access, presence: SecAccessControlCreateFlags = []) throws -> SecAccessControl {
    var error: Unmanaged<CFError>?
    guard let made = SecAccessControlCreateWithFlags(nil, access.value, [.privateKeyUsage, presence], &error) else {
      throw error!.takeRetainedValue() as Error
    }
    return made
  }

  /// The host key of R-314: in the Enclave, this device only, after first unlock, no presence check.
  public static func hostKey(_ access: Access = .afterFirstUnlock) throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
    try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: control(access))
  }
}

/// `count` items, each wrapped to `old`, opened and wrapped again to `new`. Returns the time of each and the failures.
public func wrapAgain<K: HPKEDiffieHellmanPrivateKey>(
  count: Int, old: K, oldPublic: P256.KeyAgreement.PublicKey, new: P256.KeyAgreement.PublicKey
) throws -> (times: Times, failures: Int) {
  let keys = (0..<count).map { _ in SymmetricKey(size: .bits256) }
  let before = try keys.enumerated().map { try VaultWrap.wrap($1, to: oldPublic, header: .sample($0)) }
  var times: [Double] = []
  var failures = 0
  for (n, wrap) in before.enumerated() {
    let (ok, ms) = milliseconds {
      guard let key = try? VaultWrap.open(wrap, with: old, header: .sample(n)), key == keys[n] else { return false }
      return (try? VaultWrap.wrap(key, to: new, header: .sample(n))) != nil
    }
    times.append(ms)
    if !ok { failures += 1 }
  }
  return (Times(times), failures)
}
