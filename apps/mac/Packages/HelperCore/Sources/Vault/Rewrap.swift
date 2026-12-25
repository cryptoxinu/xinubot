import CryptoKit
import XinuProtocol
import XinuSigning
import XinuVaultBox

extension VaultSealer {
  /// Another key of the owner takes the place of the one here (R-314). The daemon has a new lock for each version by then.
  /// The body also names the former key, but after a restore this Mac may hold none or another one, and the signature is
  /// what counts.
  func rekey(_ p: VaultSetupParams) throws -> VaultKeysResult {
    try state.change { state in
      let signature = try VaultSignature(p.owner, .vaultRekey, state)
      guard case .vaultRekey(let body) = signature.body, let key = Self.point(body.ownerPub),
        body.wraps.contains(where: { $0.deviceId == body.deviceId })
      else { throw HelperFailure(.invalidArgument, "this changes no key of the vault") }
      // The answer was lost, so the daemon asks again.
      if try ownerKey()?.x963Representation == key.x963Representation { return }
      try signature.use(&state, now: clock.now())
      try vault.write(Self.ownerName, key.x963Representation)
    }
    return try keys()
  }

  static func point(_ pub: String) -> P256.KeyAgreement.PublicKey? {
    bytes(ofBase64url: pub).flatMap { try? P256.KeyAgreement.PublicKey(x963Representation: $0) }
  }
}
