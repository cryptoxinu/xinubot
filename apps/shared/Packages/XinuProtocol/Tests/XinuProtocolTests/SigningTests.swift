import CryptoKit
import Foundation
import Testing
import XinuProtocol
import XinuSigning

private struct Vector: Decodable {
  let name: String
  let type: String
  let input: JSONValue
  let canonical: String
  let sha256: String
  let publicKey: String?
  let signature: String?
  let valid: Bool

  /// The text as it was received.
  var text: String {
    get throws {
      if case .string(let text) = input { text } else { try canonicalJson(input) }
    }
  }

  var value: JSONValue {
    get throws { try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }
  }
}

private struct TagInput: Decodable {
  let secret: String
  let daemonKeyHash: String
  let offerId: String
}

private let ownerKinds = SignedKind.allCases.filter { $0 != .approval && $0 != .grant }

/// Swift calls two spellings of one character equal, so texts are compared by their bytes.
private func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

@Suite("signing.vectors")
struct SigningTests {
  private let vectors: [Vector]

  init() throws { vectors = try protoFile("vectors/signing-v1.json", as: [Vector].self) }

  private func canonical(_ v: Vector) throws -> String {
    switch v.type {
    case "PairingOffer": try offerProofText(decode(PairingOffer.self, v.value))
    case "HostTag":
      try canonicalJson(
        .object(try decode(JSONObject.self, v.value).filter { $0.key != "secret" }))
    default: try canonicalJson(v.value)
    }
  }

  private func verdict(_ v: Vector) throws -> Bool {
    let text = try v.text
    let signature = v.signature ?? ""
    let signed = verifySignature(text, signature, v.publicKey ?? "")
    let accepts = { (kinds: [SignedKind]) in
      (try? parseSignedBody(text, expected: kinds)) != nil && signed
    }
    switch v.type {
    case "ActionContent": return try actionDigest(decode(ActionContent.self, v.value)) == v.sha256
    case "HostTag":
      let input = try decode(TagInput.self, v.value)
      let secret = try #require(bytes(ofBase64url: input.secret))
      return try hostTag(secret, input.daemonKeyHash, input.offerId) == signature
    case "PairingOffer":
      let offer = try decode(PairingOffer.self, v.value)
      #expect(offer.proof == signature)
      return try verifySignature(offerProofText(offer), offer.proof, offer.signPub)
    case "ProofBody":
      return (try? parseCanonical(text, as: ProofBody.self, whole: true)) != nil && signed
    case "PairingBody":
      return (try? parseCanonical(text, as: PairingBody.self, whole: true)) != nil && signed
    case "PairingAnswer":
      return (try? parseCanonical(text, as: PairingAnswer.self, whole: true)) != nil && signed
    case "ApprovalBody": return accepts([.approval])
    case "GrantBody": return accepts([.grant])
    case "OwnerBody": return accepts(ownerKinds)
    default:
      Issue.record("no check for \(v.type)")
      return false
    }
  }

  @Test("every case gives the listed text, digest and verdict")
  func cases() throws {
    #expect(vectors.count > 50)
    for v in vectors {
      #expect(same(try canonical(v), v.canonical), "\(v.name)")
      #expect(sha256Hex(v.canonical) == v.sha256, "\(v.name)")
      #expect(try verdict(v) == v.valid, "\(v.name)")
    }
  }

  @Test("a body is refused where its kind is not expected")
  func kinds() throws {
    let body = try #require(vectors.first { $0.name == "approval, once" }).canonical
    guard case .approval(let approval) = try parseSignedBody(body, expected: [.grant, .approval])
    else {
      Issue.record("not an approval")
      return
    }
    #expect(approval.decision == .once)
    #expect(throws: SigningError.otherKind) { try parseSignedBody(body, expected: ownerKinds) }
  }

  @Test("what the two languages could write in two ways is refused")
  func refused() throws {
    #expect(throws: SigningError.notWhole) { try canonicalJson(.number(0.5)) }
    #expect(throws: SigningError.notWhole) { try canonicalJson(.integer(9_007_199_254_740_992)) }
    var deep = JSONValue.null
    for _ in 0...JSONValue.maxDepth { deep = .array([deep]) }
    #expect(throws: SigningError.tooDeep) { try canonicalJson(deep) }
  }

  @Test("another spelling of the same character is another text")
  func spelling() throws {
    let body = OwnerFolder(
      expiresAt: 1, epoch: 1, deviceId: "dev", nonce: "nonce", folderId: "folder",
      path: "/caf\u{E9}", access: .read)
    let key = P256.Signing.PrivateKey()
    let text = try canonicalJson(body)
    let signature = base64url(try key.signature(for: Data(text.utf8)).rawRepresentation)
    let point = base64url(key.publicKey.x963Representation)
    #expect(verifySignature(text, signature, point))
    let other = text.replacingOccurrences(of: "\u{E9}", with: "e\u{301}", options: .literal)
    #expect(!same(text, other))
    #expect(!verifySignature(other, signature, point))
  }
}
