import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// Bytes of a value. They are overwritten when nobody holds them any more.
public final class SecretBytes: @unchecked Sendable {
  private let buffer: UnsafeMutableRawBufferPointer

  public init(copying source: some Collection<UInt8>) {
    buffer = .allocate(byteCount: source.count, alignment: 1)
    buffer.copyBytes(from: source)
  }
  deinit {
    if let base = buffer.baseAddress { memset_s(base, buffer.count, 0, buffer.count) }
    buffer.deallocate()
  }

  public var count: Int { buffer.count }
  public var bytes: UnsafeRawBufferPointer { UnsafeRawBufferPointer(buffer) }
  public func isEqual(to other: SecretBytes) -> Bool {
    count == other.count && zip(bytes, other.bytes).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }
  /// For an answer to the daemon, and for the owner's own screen.
  public func text() throws -> String {
    guard let text = String(validating: bytes, as: UTF8.self) else { throw VaultBroken() }
    return text
  }
}

extension Data {
  /// Overwrites bytes that held a value or a key, before they are given back.
  public mutating func wipe() { resetBytes(in: startIndex..<endIndex) }
}

public struct VaultFieldBytes: Sendable {
  public let name: String
  public let secret: Bool
  public let value: SecretBytes
  public init(name: String, secret: Bool, value: SecretBytes) {
    self.name = name
    self.secret = secret
    self.value = value
  }
}

/// It does not open: another vault, item, version or key, or damage. It says no more, so that no log does.
public struct VaultBroken: Error, Equatable {
  public init() {}
}

/// Who holds the private half of a key and can open what was sealed for it.
public protocol VaultKeyHolder {
  func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient
}

/// One in memory: the owner's key for one gesture, and the key from paper.
extension P256.KeyAgreement.PrivateKey: VaultKeyHolder {
  public func recipient(encapsulated: Data, info: Data) throws -> HPKE.Recipient {
    try HPKE.Recipient(
      privateKey: self, ciphersuite: VaultBox.suite, info: info, encapsulatedKey: encapsulated)
  }
}

/// The form of an envelope (contracts, section 13.16). What it binds and what it seals are lists of byte strings, each
/// after its length in four bytes, the highest first.
public enum VaultBox {
  public static let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256
  public static let wrapInfo = Data("xinu-vault-wrap/1".utf8)

  // MARK: Lists

  public static func pack(_ parts: some Collection<some Collection<UInt8>>) -> Data {
    var out = Data(capacity: parts.reduce(0) { $0 + $1.count + 4 })
    for part in parts {
      withUnsafeBytes(of: UInt32(part.count).bigEndian) { out.append(contentsOf: $0) }
      out.append(contentsOf: part)
    }
    return out
  }

  public static func unpack(_ data: Data) throws -> [SecretBytes] {
    var parts: [SecretBytes] = []
    var rest = data[...]
    while !rest.isEmpty {
      guard rest.count >= 4 else { throw VaultBroken() }
      let count = rest.prefix(4).reduce(0) { $0 << 8 | Int($1) }
      rest = rest.dropFirst(4)
      guard rest.count >= count else { throw VaultBroken() }
      parts.append(SecretBytes(copying: rest.prefix(count)))
      rest = rest.dropFirst(count)
    }
    return parts
  }

  // MARK: The parts of an envelope

  /// Everything beside the value: another vault, item, version, space, kind, title or name of a field does not open. An
  /// item without a title has an empty one here.
  public static func header(
    installation: String, item: String, version: Int, space: String, kind: VaultKind,
    title: String?, fields: [VaultFieldName], held: Bool = false
  ) -> Data {
    let names = fields.flatMap { [$0.name, $0.secret ? "secret" : "plain"] }
    return pack(
      (["xinu-vault/1", installation, item, String(version), space, kind.rawValue, title ?? ""]
        + names
        // The names come in pairs, so this one alone is none of them.
        + (held ? ["held"] : []))
        .map { Data($0.utf8) })
  }
  public static func header(_ e: VaultEnvelope) -> Data {
    header(
      installation: e.installation, item: e.item, version: e.version, space: e.space, kind: e.kind,
      title: e.title, fields: e.fields, held: e.held == true)
  }

  public static func seal(_ fields: [VaultFieldBytes], _ key: SymmetricKey, _ header: Data) throws
    -> String
  {
    var plain = pack(fields.map { $0.value.bytes })
    defer { plain.wipe() }
    return base64url(try AES.GCM.seal(plain, using: key, authenticating: header).combined!)
  }

  public static func open(_ e: VaultEnvelope, _ key: SymmetricKey) throws -> [VaultFieldBytes] {
    let values = try unseal(e.sealed, key, header(e))
    guard values.count == e.fields.count else { throw VaultBroken() }
    return zip(e.fields, values).map { .init(name: $0.name, secret: $0.secret, value: $1) }
  }

  /// Of a key that is wrapped for one use: the same item for another act does not open with it.
  public static func releaseHeader(_ e: VaultEnvelope, digest: String) -> Data {
    pack([Data("xinu-vault-release/1".utf8), Data(digest.utf8), header(e)])
  }

  private static func saidHeader(_ header: Data) -> Data {
    pack([Data("xinu-vault-said/1".utf8), header])
  }
  public static func sealSaid(_ said: [SecretBytes], _ key: SymmetricKey, _ header: Data) throws
    -> String
  {
    var plain = pack(said.map(\.bytes))
    defer { plain.wipe() }
    return base64url(
      try AES.GCM.seal(plain, using: key, authenticating: saidHeader(header)).combined!)
  }
  public static func openSaid(_ said: String, _ key: SymmetricKey, _ header: Data) throws
    -> [SecretBytes]
  {
    try unseal(said, key, saidHeader(header))
  }

  private static func unseal(_ sealed: String, _ key: SymmetricKey, _ bound: Data) throws
    -> [SecretBytes]
  {
    guard let data = bytes(ofBase64url: sealed), let box = try? AES.GCM.SealedBox(combined: data),
      var plain = try? AES.GCM.open(box, using: key, authenticating: bound)
    else { throw VaultBroken() }
    defer { plain.wipe() }
    return try unpack(plain)
  }

  // MARK: The key of a version, for one recipient

  public static func wrap(
    _ key: SymmetricKey, to recipient: P256.KeyAgreement.PublicKey, _ header: Data
  )
    throws -> VaultWrap
  {
    var sender = try HPKE.Sender(recipientKey: recipient, ciphersuite: suite, info: wrapInfo)
    var plain = key.withUnsafeBytes { Data($0) }
    defer { plain.wipe() }
    return VaultWrap(
      key: keyId(of: base64url(recipient.x963Representation)) ?? "",
      encapsulated: base64url(sender.encapsulatedKey),
      sealed: base64url(try sender.seal(plain, authenticating: header)))
  }

  /// What is no point of the curve is a broken wrap. An error of the key itself, such as a locked one, stays what it is.
  static func isPoint(_ encapsulated: Data) -> Bool {
    (try? P256.KeyAgreement.PublicKey(x963Representation: encapsulated)) != nil
  }

  public static func unwrap(_ wrap: VaultWrap, with holder: some VaultKeyHolder, _ header: Data)
    throws
    -> SymmetricKey
  {
    guard let encapsulated = bytes(ofBase64url: wrap.encapsulated),
      let sealed = bytes(ofBase64url: wrap.sealed), isPoint(encapsulated)
    else { throw VaultBroken() }
    var recipient = try holder.recipient(encapsulated: encapsulated, info: wrapInfo)
    guard var plain = try? recipient.open(sealed, authenticating: header) else {
      throw VaultBroken()
    }
    defer { plain.wipe() }
    return SymmetricKey(data: plain)
  }
}
