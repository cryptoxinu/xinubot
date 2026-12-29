import Foundation
import XinuProtocol
import XinuSigning
import XinuVerify

/// What the person who runs a computer sent to the one whose bot it will be (R-255). It holds no secret and pairs nothing
/// by itself: it says which code this device takes, and no other.
public struct Invitation: Sendable, Equatable {
  /// How the one who runs the computer calls themselves.
  public let operatorName: String
  let daemonKeyHash: String
  let linkId: String

  private struct Body: Decodable {
    struct Link: Decodable { let id: String }
    let v: Int
    let link: Link
    let daemonKeyHash: String
    let hosted: Bool
    let operatorName: String
  }
  private static let place = "join"
  private static let longest = 4096
  private static let longestName = 64

  /// Nil for anything that is not one.
  public init?(_ url: URL) {
    let parts = url.pathComponents.filter { $0 != "/" }
    guard url.scheme == AppLink.scheme, url.host() == Self.place, parts.count == 1,
      parts[0].utf8.count <= Self.longest, let data = bytes(ofBase64url: parts[0]),
      let body = try? JSONDecoder().decode(Body.self, from: data), body.v == 1, body.hosted,
      LinkKeys.isPublicKey(body.link.id),
      body.daemonKeyHash.wholeMatch(of: /[0-9a-f]{64}/) != nil
    else { return nil }
    // It stands in sentences of this app, so it is one line of words and no more.
    let name = body.operatorName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (1...Self.longestName).contains(name.count),
      !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
    else { return nil }
    operatorName = name
    daemonKeyHash = body.daemonKeyHash
    linkId = body.link.id
  }

  func names(_ code: PairingCode) -> Bool {
    code.daemonKeyHash == daemonKeyHash && code.link?.id == linkId
  }
}
