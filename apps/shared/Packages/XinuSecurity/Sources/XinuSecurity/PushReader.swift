import CryptoKit
import Foundation
import XinuPlatform
import XinuProtocol
import XinuSigning

struct AgreementKey: PushKey {
  private let pair: P256.KeyAgreement.PrivateKey
  init(_ pair: P256.KeyAgreement.PrivateKey) { self.pair = pair }

  var publicKey: String { base64url(pair.publicKey.x963Representation) }

  func key(with point: Data, salt: Data, info: Data) throws -> SymmetricKey {
    try pair.sharedSecretFromKeyAgreement(with: .init(x963Representation: point))
      .hkdfDerivedSymmetricKey(
        using: SHA256.self, salt: salt, sharedInfo: info, outputByteCount: 32)
  }
}

public enum PushError: Error, Equatable {
  /// It carries no box, or one of a form that this build does not know.
  case noBox
  /// There is no pairing here, or no key for it.
  case notPaired
}

/// Opens the box of a push with the key of the present pairing. Both the app and its notification extension use it, and
/// it changes nothing. A box for an earlier pairing does not open: its key is gone, and the device id is part of it.
public struct PushReader: Sendable {
  /// The field beside `aps`.
  public static let field = "x"
  private let identities: any IdentityStore
  private let keys: any KeyVault

  public init(identities: any IdentityStore, keys: any KeyVault) {
    self.identities = identities
    self.keys = keys
  }

  public func open(_ userInfo: [AnyHashable: Any]) throws -> PushBody {
    guard let field = userInfo[Self.field], JSONSerialization.isValidJSONObject(field),
      let sealed = try? JSONDecoder().decode(
        PushSealed.self, from: JSONSerialization.data(withJSONObject: field))
    else { throw PushError.noBox }
    return try open(sealed)
  }

  public func open(_ sealed: PushSealed) throws -> PushBody {
    guard let identity = try identities.identity(), identity.isBound,
      let key = try keys.pushKey(identity.keys)
    else { throw PushError.notPaired }
    return try key.open(sealed, for: identity.deviceId)
  }

  /// Whether the owner wants the words on this device.
  public var showsWords: Bool { (try? identities.identity())??.previews == true }
}

/// What the extension puts in the place of the two generic lines.
public struct PushNotice: Sendable, Equatable {
  /// Nil while the words are switched off: the generic ones stay.
  public let words: (title: String, body: String)?
  public let picture: Data?
  public let badge: Int?
  /// The row of the table of categories, which has the actions.
  public let category: String?
  /// Notices of one talk stand together.
  public let group: String?
  /// It makes no sound where a notice with its id stands already: this phone has rung for it.
  public let once: Bool

  public static func == (left: Self, right: Self) -> Bool {
    left.words?.title == right.words?.title && left.words?.body == right.words?.body
      && left.badge == right.badge && left.category == right.category && left.group == right.group
      && left.once == right.once && left.picture == right.picture
  }
}

extension PushBody {
  /// The talk that it leads to. Notices of one stand together.
  public var talk: String? {
    let parts = URL(string: url)?.pathComponents ?? []
    return parts.count > 1 ? parts[1] : nil
  }
}

extension PushReader {
  /// Nil for a push that this pairing cannot open, and for one that shows nothing. Then all stays as it came.
  public func notice(_ userInfo: [AnyHashable: Any]) -> PushNotice? {
    guard let identity = try? identities.identity(),
      let body = try? open(userInfo), body.kind != Self.withdraw
    else { return nil }
    return identities.preview(body, for: identity.keys)
  }

  /// The kind of a push that takes notices away and shows none.
  public static let withdraw = "withdraw"
}

extension IdentityStore {
  /// The same decision for a box opened here and a notice from the Mac's verified line.
  public func preview(_ body: PushBody, for keys: KeyRef, pictures: Bool = true) -> PushNotice {
    let current = try? identity()
    let allowed = current?.keys == keys && current?.isBound == true && current?.previews == true
    return PushNotice(
      words: allowed ? (body.title, body.body) : nil,
      picture: allowed && pictures ? noticePictures?.picture(body, for: keys) : nil,
      badge: body.badge, category: body.kind, group: body.talk, once: body.once == true)
  }
}

extension PushKey {
  func open(_ sealed: PushSealed, for device: DeviceId) throws -> PushBody {
    guard let epk = bytes(ofBase64url: sealed.epk), let nonce = bytes(ofBase64url: sealed.nonce),
      let box = bytes(ofBase64url: sealed.box), box.count > 16
    else { throw PushError.noBox }
    let key = try key(with: epk, salt: epk, info: Data("xinu-push-v1|\(device)".utf8))
    let words = try AES.GCM.open(
      AES.GCM.SealedBox(
        nonce: .init(data: nonce), ciphertext: box.dropLast(16), tag: box.suffix(16)),
      using: key, authenticating: Data(sealed.id.utf8))
    return try JSONDecoder().decode(PushBody.self, from: words)
  }
}
