import CryptoKit
import Foundation
import XinuProtocol

/// The same functions as `proto/src/signing.ts`. They check form and signature, not who may sign or until when.
public enum SigningError: Error, Equatable {
  case notCanonical
  case notWhole
  case tooDeep
  case otherKind
}

private let safe: ClosedRange<Int64> = -9_007_199_254_740_991...9_007_199_254_740_991

/// RFC 8785. Numbers are whole and safe; everything else throws.
public func canonicalJson(_ value: JSONValue) throws -> String {
  var out = ""
  try write(value, depth: 0, to: &out)
  return out
}

public func canonicalJson(_ value: some Encodable) throws -> String {
  let data = try JSONEncoder().encode(value)
  return try canonicalJson(JSONDecoder().decode(JSONValue.self, from: data))
}

private func write(_ value: JSONValue, depth: Int, to out: inout String) throws {
  guard depth <= JSONValue.maxDepth else { throw SigningError.tooDeep }
  switch value {
  case .null: out += "null"
  case .bool(let bool): out += bool ? "true" : "false"
  case .integer(let integer):
    guard safe.contains(integer) else { throw SigningError.notWhole }
    out += String(integer)
  case .number: throw SigningError.notWhole
  case .string(let string): write(string, to: &out)
  case .array(let items):
    out += "["
    for (index, item) in items.enumerated() {
      if index > 0 { out += "," }
      try write(item, depth: depth + 1, to: &out)
    }
    out += "]"
  case .object(let object):
    out += "{"
    // The standard orders keys by their UTF-16 units, which is not the order of Swift strings.
    let fields = object.sorted { $0.key.utf16.lexicographicallyPrecedes($1.key.utf16) }
    for (index, field) in fields.enumerated() {
      if index > 0 { out += "," }
      write(field.key, to: &out)
      out += ":"
      try write(field.value, depth: depth + 1, to: &out)
    }
    out += "}"
  }
}

private func write(_ string: String, to out: inout String) {
  out += "\""
  for scalar in string.unicodeScalars {
    switch scalar {
    case "\"": out += "\\\""
    case "\\": out += "\\\\"
    case "\u{08}": out += "\\b"
    case "\t": out += "\\t"
    case "\n": out += "\\n"
    case "\u{0C}": out += "\\f"
    case "\r": out += "\\r"
    case ..<" ":
      let hex = String(scalar.value, radix: 16)
      out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
    default: out.unicodeScalars.append(scalar)
    }
  }
  out += "\""
}

public func sha256Hex(_ data: some DataProtocol) -> String {
  SHA256.hash(data: data).map { byte in
    let hex = String(byte, radix: 16)
    return hex.count == 1 ? "0" + hex : hex
  }.joined()
}

public func sha256Hex(_ text: String) -> String { sha256Hex(Data(text.utf8)) }

/// Whether the digests on a sheet name each term that is signed with it, and none twice. The others on it are of terms
/// that stay as they were signed.
public func namesItsTerms(_ digests: [String], _ terms: [String]) -> Bool {
  let (named, signed) = (Set(digests), Set(terms.map { sha256Hex($0) }))
  return named.count == digests.count && signed.count == terms.count && signed.isSubset(of: named)
}

/// The value of `actions.digest`.
public func actionDigest(_ content: ActionContent) throws -> String {
  sha256Hex(try canonicalJson(content))
}

/// base64url without padding, as keys, signatures and tags travel.
public func base64url(_ data: some DataProtocol) -> String {
  Data(data).base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

/// Nil when the text is not exactly in the form that `base64url` writes.
public func bytes(ofBase64url text: String) -> Data? {
  let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  let padding = String(repeating: "=", count: (4 - plain.utf8.count % 4) % 4)
  guard let data = Data(base64Encoded: plain + padding), base64url(data) == text else { return nil }
  return data
}

/// ECDSA P-256 with SHA-256 over the UTF-8 text. Anything malformed is false.
public func verifySignature(_ body: String, _ signature: String, _ publicKey: String) -> Bool {
  guard let point = bytes(ofBase64url: publicKey), point.count == 65,
    let key = try? P256.Signing.PublicKey(x963Representation: point),
    let raw = bytes(ofBase64url: signature),
    let signature = try? P256.Signing.ECDSASignature(rawRepresentation: raw)
  else { return false }
  return key.isValidSignature(signature, for: Data(body.utf8))
}

/// What `proof` signs: every other field of the offer.
public func offerProofText(_ offer: PairingOffer) throws -> String {
  let data = try JSONEncoder().encode(offer)
  var fields = try JSONDecoder().decode(JSONObject.self, from: data)
  fields["proof"] = nil
  return try canonicalJson(.object(fields))
}

/// HMAC-SHA256 as base64url.
public func hostTag(_ secret: Data, _ daemonKeyHash: String, _ offerId: String) throws -> String {
  try tag(secret, over: ["daemonKeyHash": .string(daemonKeyHash), "offerId": .string(offerId)])
}

/// What a daemon that came back from a backup answers for a device whose secret it holds.
public func successorProof(_ secret: Data, nonce: String, daemonKeyHash: String) throws -> String {
  try tag(secret, over: ["daemonKeyHash": .string(daemonKeyHash), "nonce": .string(nonce)])
}

/// What a new device answers to show that the person at it holds the recovery key (R-252). `macKey`: from that key.
public func recoveryProof(
  _ macKey: Data, challenge: String, daemonKeyHash: String, signPub: String
) throws -> String {
  try tag(
    macKey,
    over: [
      "challenge": .string(challenge), "daemonKeyHash": .string(daemonKeyHash),
      "signPub": .string(signPub),
    ])
}

/// What this device answers to go on with its take after a lost line. `key`: the SHA-256 of the secret of that take.
public func resumeProof(
  _ key: Data, computer: String, takeId: String, gen: Int, fresh: String
) throws -> String {
  try tag(
    key,
    over: [
      "computer": .string(computer), "fresh": .string(fresh), "gen": .integer(Int64(gen)),
      "takeId": .string(takeId),
    ])
}

private func tag(_ secret: Data, over fields: JSONObject) throws -> String {
  let text = try canonicalJson(.object(fields))
  let code = HMAC<SHA256>.authenticationCode(
    for: Data(text.utf8), using: SymmetricKey(data: secret))
  return base64url(Data(code))
}

public enum SignedBody: Sendable, Equatable {
  case textWork(TextWorkOrder)
  case approval(ApprovalBody)
  case series(SeriesApprovalBody)
  case grant(GrantBody)
  case owner(OwnerBody)
}

public enum SignedKind: String, Sendable, CaseIterable {
  case approval, grant, policy, limit, proposal, automation, purge, resume, folder, resolve
  case release, rollback, restart, device, mandate, takeover, export, call, answering, retire
  case restore
  case hostedNotice = "hosted_notice"
  case approvalSeries = "approval_series"
  case unlock, lock, pin
  case houseRemove = "house_remove"
  case houseNoHeat = "house_no_heat"
  case houseAct = "house_act"
  case houseChoice = "house_choice"
  case houseCamera = "house_camera"
  case houseCameraSound = "house_camera_sound"
  case houseNetwork = "house_network"
  case vaultSetup = "vault_setup"
  case vaultChoice = "vault_choice"
  case vaultDevice = "vault_device"
  case vaultRekey = "vault_rekey"
  case vaultShow = "vault_show"
  case linkRelay = "link_relay"
  case siteFill = "site_fill"
  case phoneLine = "phone_line"
  case healthKinds = "health_kinds"
  case ownerPlace = "owner_place"
  case codeSource = "code_source"
  case planLeave = "plan_leave"
}

/// Throws for text that is not its own canonical form, an unknown field, and a kind that is not in `expected`.
public func parseSignedBody(_ body: String, expected: [SignedKind]) throws -> SignedBody {
  let parsed = try parseCanonical(body, as: KindOnly.self)
  guard let kind = SignedKind(rawValue: parsed.kind), expected.contains(kind) else {
    throw SigningError.otherKind
  }
  return switch kind {
  case .approval: .approval(try parseCanonical(body, as: ApprovalBody.self, whole: true))
  case .approvalSeries:
    .series(try parseCanonical(body, as: SeriesApprovalBody.self, whole: true))
  case .grant: .grant(try parseCanonical(body, as: GrantBody.self, whole: true))
  default: .owner(try parseCanonical(body, as: OwnerBody.self, whole: true))
  }
}

private struct KindOnly: Decodable { let kind: String }

/// Reads a text and, with `whole`, compares what was read with it byte by byte. That refuses a key given twice, a null
/// in place of an absent field, an escape that is not needed and any space outside a string.
private func parseCanonical<T: Decodable>(_ body: String, as type: T.Type) throws -> T {
  try JSONDecoder().decode(T.self, from: Data(body.utf8))
}

public func parseCanonical<T: Codable>(_ body: String, as type: T.Type, whole: Bool) throws -> T {
  let value = try parseCanonical(body, as: type)
  // Swift calls two spellings of one character equal, so the bytes are compared.
  guard try !whole || canonicalJson(value).utf8.elementsEqual(body.utf8) else {
    throw SigningError.notCanonical
  }
  return value
}

/// The id of a key: base64url of the SHA-256 of its public bytes. Nil when they are not a key's.
public func keyId(of publicKey: String) -> String? {
  guard let point = bytes(ofBase64url: publicKey), point.count == 65,
    (try? P256.Signing.PublicKey(x963Representation: point)) != nil
  else { return nil }
  return base64url(Data(SHA256.hash(data: point)))
}
