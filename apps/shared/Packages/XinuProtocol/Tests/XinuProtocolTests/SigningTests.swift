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

/// A sheet with the bodies of the terms that are signed under the same gesture.
private struct SelectionInput: Decodable {
  let sheet: MandateBody
  let terms: [GrantBody]
}

private struct ProofInput: Decodable {
  let secret: String
  let daemonKeyHash: String
  let nonce: String
}
private struct ResumeInput: Decodable {
  let secret: String
  let computer: String
  let takeId: String
  let gen: Int
  let fresh: String
}

/// The keys by which the daemon finds another copy of a send.
private struct SendKeys: Decodable {
  struct Case: Decodable {
    let name: String
    let target: JSONValue
    let destination: String
    let words: String
    let targetDigest: String
    let textDigest: String
  }
  let key: String
  let cases: [Case]
}

private let ownerKinds = SignedKind.allCases.filter {
  ![.approval, .approvalSeries, .grant].contains($0)
}

/// Their signatures are good, and yet no version takes their shape any more.
private let retired: Set = [
  "offer, with a link key", "offer, another link key", "owner, how the app locks",
]

/// Swift calls two spellings of one character equal, so texts are compared by their bytes.
private func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

@Suite("signing.vectors")
struct SigningTests {
  private let vectors: [Vector]

  init() throws { vectors = try protoFile("vectors/signing-v1.json", as: [Vector].self) }

  private func canonical(_ v: Vector) throws -> String {
    switch v.type {
    case "PairingOffer" where retired.contains(v.name):
      try canonicalJson(.object(try decode(JSONObject.self, v.value).filter { $0.key != "proof" }))
    case "PairingOffer": try offerProofText(decode(PairingOffer.self, v.value))
    case "HostTag", "SuccessorProof", "ResumeProof":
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
    case "SuccessorProof":
      let input = try decode(ProofInput.self, v.value)
      let secret = try #require(bytes(ofBase64url: input.secret))
      return try successorProof(secret, nonce: input.nonce, daemonKeyHash: input.daemonKeyHash)
        == signature
    case "ResumeProof":
      let input = try decode(ResumeInput.self, v.value)
      let key = try #require(bytes(ofBase64url: input.secret))
      return try resumeProof(
        key, computer: input.computer, takeId: input.takeId, gen: input.gen, fresh: input.fresh)
        == signature
    case "PairingOffer" where retired.contains(v.name):
      return (try? decode(PairingOffer.self, v.value)) != nil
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
    case "SeriesApprovalBody": return accepts([.approvalSeries])
    case "GrantBody": return accepts([.grant])
    case "OwnerBody": return accepts(ownerKinds)
    case "MandateSelection":
      let input = try decode(SelectionInput.self, v.value)
      return namesItsTerms(input.sheet.grants, try input.terms.map { try canonicalJson($0) })
    default:
      Issue.record("no check for \(v.type)")
      return false
    }
  }

  @Test("SignedKind has exactly the kinds of the signed bodies in the contract")
  func contractKinds() throws {
    let schema = try protoFile("schema/signing.json", as: JSONObject.self)
    let definitions = try decode([String: JSONObject].self, #require(schema["$defs"]))
    let owners = try decode([[String: String]].self, #require(definitions["OwnerBody"]?["oneOf"]))
    var bodies = ["ApprovalBody", "SeriesApprovalBody", "GrantBody"]
    let prefix = "#/$defs/"
    for owner in owners {
      let reference = try #require(owner["$ref"])
      try #require(reference.hasPrefix(prefix))
      bodies.append(String(reference.dropFirst(prefix.count)))
    }
    let kinds = try bodies.map { body in
      let properties = try decode(JSONObject.self, #require(definitions[body]?["properties"]))
      let kind = try decode([String: String].self, #require(properties["kind"]))
      return try #require(kind["const"])
    }
    #expect(kinds.sorted() == SignedKind.allCases.map(\.rawValue).sorted())
  }

  @Test("every case gives the listed text, digest and verdict")
  func cases() throws {
    #expect(vectors.count > 50)
    for v in vectors {
      #expect(same(try canonical(v), v.canonical), "\(v.name)")
      #expect(sha256Hex(v.canonical) == v.sha256, "\(v.name)")
      #expect(try verdict(v) == (v.valid && !retired.contains(v.name)), "\(v.name)")
    }
  }

  @Test("the keys of every send are those of its canonical destination and its words")
  func sendKeys() throws {
    let file = try protoFile("vectors/send-keys-v1.json", as: SendKeys.self)
    let key = SymmetricKey(data: try #require(bytes(ofBase64url: file.key)))
    let digest = { (what: String, words: String) in
      HMAC<SHA256>.authenticationCode(for: Data("\(what)\n\(words)".utf8), using: key)
        .map { String(format: "%02x", $0) }.joined()
    }
    #expect(file.cases.count >= 10)
    for c in file.cases {
      let destination = try JSONDecoder().decode(JSONValue.self, from: Data(c.destination.utf8))
      #expect(same(try canonicalJson(destination), c.destination), "\(c.name)")
      #expect(digest("target", c.destination) == c.targetDigest, "\(c.name)")
      #expect(digest("text", c.words) == c.textDigest, "\(c.name)")
      // The exact target is what an owner signs, so both languages must read it.
      #expect(
        try JSONDecoder().decode(JSONValue.self, from: Data(canonicalJson(c.target).utf8))
          == c.target)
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
      path: "/caf\u{E9}", access: .read, space: "work")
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
