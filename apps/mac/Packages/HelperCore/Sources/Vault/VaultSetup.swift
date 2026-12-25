import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// A body that the owner signed for the vault, once this Mac has checked it against its own keys and epoch. The word
/// of the daemon counts for nothing here (R-265).
struct VaultSignature {
  let body: OwnerBody
  /// Its nonce, as the state remembers used ones.
  let name: String
  let digest: String

  init(_ owner: OwnerSigned, _ kind: SignedKind, _ state: HelperState) throws {
    let key = try AuthorityVerifier.key(owner.keyId, state)
    guard verifySignature(owner.body, owner.signature, key.pub) else {
      throw HelperFailure(.badSignature, "the signature does not check")
    }
    do {
      guard case .owner(let body) = try parseSignedBody(owner.body, expected: [kind]) else {
        throw SigningError.otherKind
      }
      self.body = body
    } catch SigningError.otherKind {
      throw HelperFailure(.approvalMismatch, "the signature is of another kind")
    } catch {
      throw HelperFailure(.badSignature, "the signed text is not of the known form")
    }
    digest = sha256Hex(owner.body)
    let part = try Part(body)
    guard part.deviceId == key.deviceId else {
      throw HelperFailure(.approvalMismatch, "the signature is of another device")
    }
    (at, epoch) = (part.expiresAt, part.epoch)
    name = "\(owner.keyId) \(part.nonce)"
  }

  private let at: Int
  private let epoch: Int
  /// The fields that these bodies share.
  private struct Part {
    let deviceId: String
    let nonce: String
    let expiresAt: Int
    let epoch: Int
    init(_ body: OwnerBody) throws {
      switch body {
      case .vaultSetup(let b):
        (deviceId, nonce, expiresAt, epoch) = (b.deviceId, b.nonce, b.expiresAt, b.epoch)
      case .vaultChoice(let b):
        (deviceId, nonce, expiresAt, epoch) = (b.deviceId, b.nonce, b.expiresAt, b.epoch)
      default: throw HelperFailure(.approvalMismatch, "the signature is not for the vault")
      }
    }
  }

  /// Takes it, once. A repeat of the same body is known by its digest before this.
  func use(_ state: inout HelperState, now: Date) throws {
    guard epoch == state.epoch else { throw AuthorityVerifier.stale }
    guard at > now.millis else {
      throw HelperFailure(.approvalExpired, "the permission has expired")
    }
    guard state.used[name] == nil else {
      throw HelperFailure(.conflict, "this permission was used before")
    }
    state.used[name] = .init(expiresAt: at, digest: digest, operation: "vault")
  }
}

extension VaultSealer {
  /// The public halves alone, and for an item what is chosen for it here.
  func keys(of item: String? = nil) throws -> VaultKeysResult {
    VaultKeysResult(
      hostPub: base64url(try host.publicKey().x963Representation),
      ownerPub: try ownerKey().map { base64url($0.x963Representation) },
      chosen: item.map {
        let its = state.now.chosen($0)
        return VaultHeld(choice: its.choice, count: its.count)
      })
  }

  /// The owner's key, once. Another one comes only with every item sealed again for it.
  func setUp(_ p: VaultSetupParams) throws -> VaultKeysResult {
    try state.change { state in
      let signature = try VaultSignature(p.owner, .vaultSetup, state)
      guard case .vaultSetup(let body) = signature.body,
        let point = bytes(ofBase64url: body.ownerPub),
        let key = try? P256.KeyAgreement.PublicKey(x963Representation: point),
        body.wraps.contains(where: { $0.deviceId == body.deviceId })
      else { throw HelperFailure(.invalidArgument, "this sets up no vault") }
      if let old = try ownerKey() {
        guard old.x963Representation == key.x963Representation else {
          throw HelperFailure(.conflict, "the vault is set up already")
        }
        return
      }
      try signature.use(&state, now: clock.now())
      try vault.write(Self.ownerName, key.x963Representation)
    }
    return try keys()
  }
}
