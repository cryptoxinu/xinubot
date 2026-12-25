import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

extension HelperState {
  /// Who asks to be let into the vault, once this Mac has checked the question with the key it knows from the pairing.
  /// Nil for one that is not signed by a device that approves now, or that the owner is still asked about.
  func asker(_ word: VaultWord) -> VaultAsker? {
    guard let ask = try? parseCanonical(word.body, as: VaultAsk.self, whole: true),
      ask.v == 1, ask.kind == "vault_ask", ask.epoch == epoch,
      let device = devices[ask.deviceId], !device.revoked, device.asked != true,
      activeKey(of: ask.deviceId) != nil,
      verifySignature(word.body, word.signature, device.signPub),
      VaultSealer.point(ask.vaultPub) != nil
    else { return nil }
    return .init(deviceId: ask.deviceId, vaultPub: ask.vaultPub)
  }
}

extension VaultSealer {
  /// The public halves that this Mac has. With a nonce they are signed, for the device that sent it.
  func keys(_ p: VaultKeysParams = .init()) throws -> VaultKeysResult {
    let hostPub = base64url(try host.publicKey().x963Representation)
    let ownerPub = try ownerKey().map { base64url($0.x963Representation) }
    let recoveryPub = try recoveryKey().map { base64url($0.x963Representation) }
    let said = try p.nonce.map { nonce in
      guard let signer else {
        throw HelperFailure(.unsupported, "Xinu Host has no key of its own to sign with")
      }
      let now = state.now
      let body = try canonicalJson(
        VaultSaid(
          nonce: nonce, hostPub: hostPub, ownerPub: ownerPub, recoveryPub: recoveryPub,
          devices: (p.asks ?? []).compactMap(now.asker)))
      return VaultWord(body: body, signature: try signer.sign(body))
    }
    return VaultKeysResult(
      hostPub: hostPub, ownerPub: ownerPub, recoveryPub: recoveryPub,
      chosen: p.item.map {
        let its = state.now.chosen($0)
        return VaultHeld(choice: its.choice, count: its.count)
      }, said: said)
  }

  /// The public half of the paper key, once one was made. It lies here as text.
  func recoveryKey() throws -> P256.KeyAgreement.PublicKey? {
    guard let data = try vault.read(Self.recoveryName) else { return nil }
    guard let key = Self.point(String(decoding: data, as: UTF8.self)) else {
      throw HelperFailure(.vaultUnavailable, "the key of the paper is damaged on this Mac")
    }
    return key
  }
}
