import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// The owner's key pair with its private half, in memory for one gesture (R-314). It rests nowhere: each device of the
/// owner holds it sealed for a key that never leaves that device.
public struct OwnerKey: VaultKeyHolder, Sendable {
  static let info = Data("xinu-vault-owner/1".utf8)
  static let proofInfo = Data("xinu-vault-proof/1".utf8)
  private let key: P256.KeyAgreement.PrivateKey

  /// A new one, at set-up.
  public init() { key = P256.KeyAgreement.PrivateKey() }

  /// What a wrap for this device holds. It must be the private half of just this public one.
  public init(_ wrap: String, for pub: String, with holder: some VaultKeyHolder) throws {
    guard let bound = bytes(ofBase64url: pub) else { throw VaultBroken() }
    var raw = try Sealed(wrap).open(with: holder, info: Self.info, bound)
    defer { raw.wipe() }
    guard let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw),
      key.publicKey.x963Representation == bound
    else { throw VaultBroken() }
    self.key = key
  }

  public var pub: String { base64url(key.publicKey.x963Representation) }
  var publicKey: P256.KeyAgreement.PublicKey { key.publicKey }

  /// For one device: `<encapsulated>.<sealed>`.
  public func wrapped(for devicePub: String) throws -> String {
    var raw = key.rawRepresentation
    defer { raw.wipe() }
    return try Sealed(raw, for: devicePub, info: Self.info, key.publicKey.x963Representation).text
  }

  /// Lets a device in, or the paper key with the name `recovery`.
  public func letIn(_ recipient: String, _ vaultPub: String) throws -> OwnerKeyWrap {
    OwnerKeyWrap(
      deviceId: recipient, vaultPub: vaultPub, wrap: try wrapped(for: vaultPub),
      proof: proof(of: recipient, vaultPub))
  }

  /// Only who holds this key can write it. So a later holder knows whom the earlier ones let in, whatever the daemon
  /// says.
  public func proof(of recipient: String, _ vaultPub: String) -> String {
    var raw = key.rawRepresentation
    defer { raw.wipe() }
    let prover = HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: raw), info: Self.proofInfo, outputByteCount: 32)
    let text = Data("\(recipient)\n\(vaultPub)".utf8)
    return base64url(Data(HMAC<SHA256>.authenticationCode(for: text, using: prover)))
  }

  public func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try key.recipient(encapsulated: encapsulated, info: info)
  }

  /// The fields of an item.
  public func open(_ e: VaultEnvelope) throws -> [VaultFieldBytes] {
    try VaultBox.open(e, try itemKey(e))
  }

  /// What the owner had written, sealed under the key of the item.
  public func openSaid(_ said: String, of e: VaultEnvelope) throws -> [SecretBytes] {
    try VaultBox.openSaid(said, try itemKey(e), VaultBox.header(e))
  }

  /// The key of this version for the Mac, which goes into a signed "Always".
  public func hostWrap(of e: VaultEnvelope, for hostPub: String) throws -> String {
    guard let point = bytes(ofBase64url: hostPub),
      let host = try? P256.KeyAgreement.PublicKey(x963Representation: point)
    else { throw VaultBroken() }
    let wrap = try VaultBox.wrap(try itemKey(e), to: host, VaultBox.header(e))
    return "\(wrap.encapsulated).\(wrap.sealed)"
  }

  /// The key of this version for one act, wrapped for the key that Xinu Host made for it (R-327). `offer` is checked by
  /// whoever calls this: its signature, its item and its act.
  public func release(_ e: VaultEnvelope, for offer: VaultOffer) throws -> VaultWrap {
    guard e.item == offer.item, e.version == offer.version,
      let point = bytes(ofBase64url: offer.pub),
      let host = try? P256.KeyAgreement.PublicKey(x963Representation: point)
    else { throw VaultBroken() }
    return try VaultBox.wrap(
      try itemKey(e), to: host, VaultBox.releaseHeader(e, digest: offer.digest))
  }

  private func itemKey(_ e: VaultEnvelope) throws -> SymmetricKey {
    guard let wrap = e.owner else { throw VaultBroken() }
    return try VaultBox.unwrap(wrap, with: self, VaultBox.header(e))
  }
}

/// `<encapsulated>.<sealed>`, both base64url.
struct Sealed {
  let encapsulated: Data
  let sealed: Data

  init(_ text: String) throws {
    let parts = text.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 2, let first = bytes(ofBase64url: String(parts[0])),
      let second = bytes(ofBase64url: String(parts[1])), VaultBox.isPoint(first)
    else { throw VaultBroken() }
    (encapsulated, sealed) = (first, second)
  }
  init(_ plain: Data, for pub: String, info: Data, _ bound: Data) throws {
    guard let point = bytes(ofBase64url: pub),
      let recipient = try? P256.KeyAgreement.PublicKey(x963Representation: point)
    else { throw VaultBroken() }
    var sender = try HPKE.Sender(recipientKey: recipient, ciphersuite: VaultBox.suite, info: info)
    encapsulated = sender.encapsulatedKey
    sealed = try sender.seal(plain, authenticating: bound)
  }
  var text: String { "\(base64url(encapsulated)).\(base64url(sealed))" }

  func open(with holder: some VaultKeyHolder, info: Data, _ bound: Data) throws -> Data {
    var recipient = try holder.recipient(encapsulated: encapsulated, info: info)
    guard let plain = try? recipient.open(sealed, authenticating: bound) else {
      throw VaultBroken()
    }
    return plain
  }
}

extension VaultWrap {
  /// The wrap of a signed "Always", as the helper and the database hold it.
  public init(_ text: String, for hostPub: String) throws {
    let parts = try Sealed(text)
    guard let key = keyId(of: hostPub) else { throw VaultBroken() }
    self.init(
      key: key, encapsulated: base64url(parts.encapsulated), sealed: base64url(parts.sealed))
  }
}
