import CryptoKit

/// Where the key on paper goes beside the backups, so that nobody types it twice: it opens the vault when no device of
/// the owner is left (R-315). The app connects it with the helper.
public protocol VaultOpening: Sendable {
  /// In memory alone, and for 30 minutes at most. Nil: it is not needed any more.
  func hold(_ key: P256.KeyAgreement.PrivateKey?)
  /// The whole backup was opened with the paper that is held. Throws what the owner has to know when that paper does not
  /// open the vault in it.
  func opensInDrill() async throws
}

/// While the vault has no way in from paper.
public struct NoVaultOpening: VaultOpening {
  public init() {}
  public func hold(_ key: P256.KeyAgreement.PrivateKey?) {}
  public func opensInDrill() async throws {}
}
