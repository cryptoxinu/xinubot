import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// Bytes of a value. They are overwritten when nobody holds them any more.
final class SecretBytes: @unchecked Sendable {
  private let buffer: UnsafeMutableRawBufferPointer

  init(copying source: some Collection<UInt8>) {
    buffer = .allocate(byteCount: source.count, alignment: 1)
    buffer.copyBytes(from: source)
  }
  deinit {
    if let base = buffer.baseAddress { memset_s(base, buffer.count, 0, buffer.count) }
    buffer.deallocate()
  }

  var count: Int { buffer.count }
  var bytes: UnsafeRawBufferPointer { UnsafeRawBufferPointer(buffer) }
  func isEqual(to other: SecretBytes) -> Bool {
    count == other.count && zip(bytes, other.bytes).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }
  /// For an answer to the daemon alone.
  func text() throws -> String {
    guard let text = String(validating: bytes, as: UTF8.self) else { throw VaultBox.broken }
    return text
  }
}

extension Data {
  /// Overwrites bytes that held a value or a key, before they are given back.
  mutating func wipe() { resetBytes(in: startIndex..<endIndex) }
}

struct VaultFieldBytes {
  let name: String
  let secret: Bool
  let value: SecretBytes
}

/// The form of an envelope (contracts, section 13.16). What it binds and what it seals are lists of byte strings, each
/// after its length in four bytes, the highest first.
enum VaultBox {
  static let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256
  static let wrapInfo = Data("xinu-vault-wrap/1".utf8)
  static let broken = HelperFailure(.vaultUnavailable, "an item of the vault cannot be opened")

  // MARK: Lists

  static func pack(_ parts: some Collection<some Collection<UInt8>>) -> Data {
    var out = Data(capacity: parts.reduce(0) { $0 + $1.count + 4 })
    for part in parts {
      withUnsafeBytes(of: UInt32(part.count).bigEndian) { out.append(contentsOf: $0) }
      out.append(contentsOf: part)
    }
    return out
  }

  static func unpack(_ data: Data) throws -> [SecretBytes] {
    var parts: [SecretBytes] = []
    var rest = data[...]
    while !rest.isEmpty {
      guard rest.count >= 4 else { throw broken }
      let count = rest.prefix(4).reduce(0) { $0 << 8 | Int($1) }
      rest = rest.dropFirst(4)
      guard rest.count >= count else { throw broken }
      parts.append(SecretBytes(copying: rest.prefix(count)))
      rest = rest.dropFirst(count)
    }
    return parts
  }

  // MARK: The parts of an envelope

  /// Everything beside the value: another vault, item, version, space, kind or name of a field does not open.
  static func header(
    installation: String, item: String, version: Int, space: String, kind: VaultKind,
    fields: [VaultFieldName], held: Bool = false
  ) -> Data {
    let names = fields.flatMap { [$0.name, $0.secret ? "secret" : "plain"] }
    return pack(
      (["xinu-vault/1", installation, item, String(version), space, kind.rawValue] + names
        // The names come in pairs, so this one alone is none of them.
        + (held ? ["held"] : []))
        .map { Data($0.utf8) })
  }
  static func header(_ e: VaultEnvelope) -> Data {
    header(
      installation: e.installation, item: e.item, version: e.version, space: e.space, kind: e.kind,
      fields: e.fields, held: e.held == true)
  }

  static func seal(_ fields: [VaultFieldBytes], _ key: SymmetricKey, _ header: Data) throws
    -> String
  {
    var plain = pack(fields.map { $0.value.bytes })
    defer { plain.wipe() }
    return base64url(try AES.GCM.seal(plain, using: key, authenticating: header).combined!)
  }

  static func open(_ e: VaultEnvelope, _ key: SymmetricKey) throws -> [VaultFieldBytes] {
    let values = try unseal(e.sealed, key, header(e))
    guard values.count == e.fields.count else { throw broken }
    return zip(e.fields, values).map { .init(name: $0.name, secret: $0.secret, value: $1) }
  }

  private static func saidHeader(_ header: Data) -> Data {
    pack([Data("xinu-vault-said/1".utf8), header])
  }
  static func sealSaid(_ said: [SecretBytes], _ key: SymmetricKey, _ header: Data) throws -> String
  {
    var plain = pack(said.map(\.bytes))
    defer { plain.wipe() }
    return base64url(
      try AES.GCM.seal(plain, using: key, authenticating: saidHeader(header)).combined!)
  }
  static func openSaid(_ said: String, _ key: SymmetricKey, _ header: Data) throws -> [SecretBytes]
  {
    try unseal(said, key, saidHeader(header))
  }

  private static func unseal(_ sealed: String, _ key: SymmetricKey, _ bound: Data) throws
    -> [SecretBytes]
  {
    guard let data = bytes(ofBase64url: sealed), let box = try? AES.GCM.SealedBox(combined: data),
      var plain = try? AES.GCM.open(box, using: key, authenticating: bound)
    else { throw broken }
    defer { plain.wipe() }
    return try unpack(plain)
  }

  // MARK: The key of a version, for one recipient

  static func wrap(_ key: SymmetricKey, to recipient: P256.KeyAgreement.PublicKey, _ header: Data)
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

  static func unwrap(_ wrap: VaultWrap, with host: any VaultHostKey, _ header: Data) throws
    -> SymmetricKey
  {
    guard let encapsulated = bytes(ofBase64url: wrap.encapsulated),
      let sealed = bytes(ofBase64url: wrap.sealed),
      // Bytes that are no key would make CryptoKit fail with an error of its own, and with it every other item.
      (try? P256.KeyAgreement.PublicKey(x963Representation: encapsulated)) != nil
    else { throw broken }
    var recipient = try host.recipient(encapsulated: encapsulated, info: wrapInfo)
    guard var plain = try? recipient.open(sealed, authenticating: header) else { throw broken }
    defer { plain.wipe() }
    return SymmetricKey(data: plain)
  }
}
