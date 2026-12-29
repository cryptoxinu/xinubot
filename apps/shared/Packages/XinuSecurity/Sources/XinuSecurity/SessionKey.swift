import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning
import XinuVerify

/// The key of one opening of the app (R-703). It lives in the memory of this app and nowhere else, so whatever ends the
/// app or closes it ends the key too. The owner's face signs its public half, and it proves what they order after that.
public struct SessionKey: Sendable {
  public let id: String
  private let key: P256.Signing.PrivateKey

  public init() {
    id = Wire.nonce()
    key = P256.Signing.PrivateKey()
  }

  /// The uncompressed point as base64url, as it travels.
  public var publicKey: String { base64url(key.publicKey.x963Representation) }

  /// `words`: the blocks of a message, or what a request that waited asks. `thread`: the talk, or the id of that request.
  public func proof(
    op: String, thread: String, words: JSONValue, at: Millis
  ) throws -> SessionProof {
    let text = try canonicalJson(
      .object([
        "v": .integer(1), "kind": .string("order"), "at": .integer(Int64(at)),
        "op": .string(op), "session": .string(id), "thread": .string(thread),
        "words": .string(sha256Hex(try canonicalJson(words))),
      ]))
    let signature = try key.signature(for: Data(text.utf8)).rawRepresentation
    return SessionProof(id: id, at: at, signature: base64url(signature))
  }
}
