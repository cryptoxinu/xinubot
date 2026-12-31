import Foundation
import XinuProtocol
import XinuSigning

/// What the code of a Mac that wants to be let in says (R-519): its offer, and the secret by which it will know the host.
/// The secret is in this code and in the memory of that Mac, and nowhere else.
public struct OfferCode: Codable, Sendable, Equatable {
  /// Longer than any offer with all its keys, and still a code that a camera reads at arm's length.
  public static let longest = 2048
  /// So long an offer counts, from the moment it was made (contracts, section 11).
  public static let life = 120_000

  public let offer: PairingOffer
  private let secret: String

  public init(_ offer: PairingOffer, secret: Data) {
    self.offer = offer
    self.secret = base64url(secret)
  }

  /// A Mac that only helps: it has no app of the owner's on it and approves nothing (R-683).
  public var isHelper: Bool { offer.kind == .node }

  /// Nil for anything that is not the whole offer of a Mac with the proof of its own key. Addresses are none.
  public init?(scanned text: String) {
    guard text.utf8.count <= Self.longest,
      let code = try? JSONDecoder().decode(OfferCode.self, from: Data(text.utf8)),
      code.offer.kind == .mac || code.isHelper, code.secretBytes?.count == 32,
      !code.isHelper || (code.offer.approvePub == nil && !code.offer.hostInstalled),
      let link = code.offer.link, LinkKeys.isPublicKey(link.id),
      let proven = try? offerProofText(code.offer),
      verifySignature(proven, code.offer.proof, code.offer.signPub)
    else { return nil }
    self = code
  }

  /// What the owner signs to let this Mac in. Who signs, when and in which epoch is filled in at the signature.
  public var asked: OwnerBody {
    .device(
      OwnerDevice(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", offerId: offer.offerId,
        offerIssuedAt: offer.issuedAt, offerExpiresAt: offer.expiresAt, name: offer.name,
        deviceKind: isHelper ? .node : .mac, signPub: offer.signPub, approvePub: offer.approvePub,
        link: offer.link,
        hostInstalled: offer.hostInstalled))
  }

  public func text() throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(self), as: UTF8.self)
  }

  private var secretBytes: Data? { bytes(ofBase64url: secret) }

  /// What the device that lets this Mac in sends to the host, so that the Mac knows the host by it.
  public func tag(for daemonPub: String) -> String? {
    guard let secretBytes, let hash = Wire.keyHash(daemonPub) else { return nil }
    return try? hostTag(secretBytes, hash, offer.offerId)
  }
}
