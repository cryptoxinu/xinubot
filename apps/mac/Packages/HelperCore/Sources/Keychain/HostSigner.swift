import CryptoKit
import Foundation
import Security
import Synchronization
import XinuSigning

/// The key with which Xinu Host itself signs what it says, so that a daemon that was taken over cannot say it in its
/// place. A phone knows the public half from the code that it scanned on this Mac. Each text that is signed names its
/// kind, so that one is never taken for another.
public protocol HostSigning: Sendable {
  func publicKey() throws -> P256.Signing.PublicKey
  /// The raw signature as base64url.
  func sign(_ text: String) throws -> String
  /// A new key in place of one that cannot be read. One that can stays.
  func replaceUnreadable() throws
}

extension HostSigning {
  public func replaceUnreadable() throws {}
}

extension HelperFailure {
  /// Only the owner may let another key take its place.
  public static let signingKeyUnreadable = HelperFailure(
    .toolFailed, "the signing key of this Mac cannot be read")
}

/// Made in the Secure Enclave at the first use: this device only, after the first unlock. Its handle is kept as the one
/// of `EnclaveHostKey`, in the Keychain access group of the helper and nowhere else.
public final class EnclaveHostSigner: HostSigning {
  static let name = "host.sign"
  private let vault: any SecretVault
  private let key = Mutex<SecureEnclave.P256.Signing.PrivateKey?>(nil)

  public init(vault: any SecretVault) { self.vault = vault }

  public func publicKey() throws -> P256.Signing.PublicKey { try load().publicKey }

  public func sign(_ text: String) throws -> String {
    base64url(try load().signature(for: Data(text.utf8)).rawRepresentation)
  }

  private func load() throws -> SecureEnclave.P256.Signing.PrivateKey {
    try key.withLock { held in
      if let held { return held }
      let key: SecureEnclave.P256.Signing.PrivateKey
      if let handle = try vault.read(Self.name) {
        // Never replaced by itself: every phone would then take this Mac for another one until it is paired again.
        guard let old = Self.open(handle) else { throw HelperFailure.signingKeyUnreadable }
        key = old
      } else {
        key = try Self.make()
        try vault.write(Self.name, key.dataRepresentation)
      }
      held = key
      return key
    }
  }

  public func replaceUnreadable() throws {
    try key.withLock { held in
      guard held == nil, let handle = try vault.read(Self.name), Self.open(handle) == nil
      else { return }
      let key = try Self.make()
      try vault.write(Self.name, key.dataRepresentation)
      held = key
    }
  }

  private static func open(_ handle: Data) -> SecureEnclave.P256.Signing.PrivateKey? {
    try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: handle)
  }

  private static func make() throws -> SecureEnclave.P256.Signing.PrivateKey {
    guard SecureEnclave.isAvailable,
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil)
    else { throw HelperFailure(.vaultUnavailable, "this Mac has no Secure Enclave") }
    return try .init(accessControl: access)
  }
}
