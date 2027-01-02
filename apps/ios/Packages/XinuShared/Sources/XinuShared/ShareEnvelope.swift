import CryptoKit
import Foundation
import XinuPlatform
import XinuProtocol
import XinuSigning

/// What the owner shared from another app, with their own words about it. It waits on this phone, sealed, until they
/// have opened the app, seen it there and sent it.
public struct ShareEnvelope: Codable, Sendable, Equatable, Identifiable {
  /// The `clientOpId` of its message, so that it becomes one message however often it is sent.
  public let id: UUID
  public let comment: String
  public let items: [SharedItem]
  /// The one that was named already, as through Siri. The owner can still pick another.
  public let bot: Slug?
  /// It belongs into the vault, in this space, and to no bot. The owner said so in the other app (L84a, rule 7).
  public let vault: Slug?
  public let createdAt: Date

  public init(
    id: UUID, comment: String, items: [SharedItem], bot: Slug? = nil, vault: Slug? = nil,
    createdAt: Date
  ) {
    self.id = id
    self.bot = bot
    self.vault = vault
    self.comment = comment
    self.items = items
    self.createdAt = createdAt
  }

  /// So long it waits. Then it goes, and the owner is told.
  public static let age: TimeInterval = 48 * 60 * 60

  public func isTooOld(at now: Date) -> Bool { now.timeIntervalSince(createdAt) >= Self.age }
}

/// "Put into the vault" in the share sheet. It goes with `VAULT_SCAN` and `VAULT_FILES` of the Mac. On since
/// 2027-01-01 by the owner's decision. Still owed: on a real iPhone a made-up card, a text and a PDF came from Photos, Notes
/// and Files into the vault, and the shared container held one sealed envelope before the unlock and nothing after it.
public enum SharesToVault {
  public static let isOn = true
  /// The two spaces that every installation has (R-1).
  public static let spaces: [(slug: Slug, name: String)] = [
    ("personal", "Personal"), ("work", "Work"),
  ]
}

public enum SharedItem: Codable, Sendable, Equatable {
  case text(String)
  case link(URL)
  /// `type` is its media type. `path` names the sealed bytes inside the envelope.
  case file(name: String, type: String, path: String)
}

public enum ShareError: Error, Equatable {
  /// This phone belongs to no Mac, or its app has not made the key yet.
  case notPaired
  /// So many wait already.
  case full
  /// One file is larger than a message may hold.
  case tooLarge
  /// More things than one message takes.
  case tooMany
  /// More words than one message takes.
  case tooLong
  case nothing
  /// Damaged, or sealed for a key that is gone.
  case unreadable
}

/// The box of one envelope, as the box of a push (`XinuSecurity`, `PushReader`) with a purpose of its own in the key.
/// Whoever seals it needs only the public half. The key is used for this envelope alone, so the place of a piece can
/// serve as its nonce.
struct ShareBox: Sendable {
  /// A large file is sealed so much at a time, for an extension has little memory.
  static let piece = 1 << 20
  private static let tag = 16

  let id: UUID
  /// The public half that was made for this envelope. It stands in front of the sealed letter.
  let point: Data
  private let key: SymmetricKey

  static func info(_ device: DeviceId) -> Data { Data("xinu-share-v1|\(device)".utf8) }

  /// `recipient`: the public half of the push key as it travels.
  init(sealing id: UUID, to recipient: String, on device: DeviceId) throws {
    guard let raw = bytes(ofBase64url: recipient),
      let theirs = try? P256.KeyAgreement.PublicKey(x963Representation: raw)
    else { throw ShareError.notPaired }
    let mine = P256.KeyAgreement.PrivateKey()
    self.id = id
    point = mine.publicKey.x963Representation
    key = try mine.sharedSecretFromKeyAgreement(with: theirs).hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: point, sharedInfo: Self.info(device), outputByteCount: 32)
  }

  init(opening id: UUID, point: Data, with own: any PushKey, on device: DeviceId) throws {
    self.id = id
    self.point = point
    key = try own.key(with: point, salt: point, info: Self.info(device))
  }

  private func nonce(_ part: Int, _ piece: Int) throws -> AES.GCM.Nonce {
    try AES.GCM.Nonce(
      data: withUnsafeBytes(of: UInt32(part).bigEndian) { Data($0) }
        + withUnsafeBytes(of: UInt64(piece).bigEndian) { Data($0) })
  }

  /// Which piece of what this is, and whether it is the last one, so that none can be left out or cut off.
  private func place(_ part: Int, _ piece: Int, _ isLast: Bool) -> Data {
    Data("\(id.uuidString.lowercased())|\(part)|\(piece)|\(isLast ? "last" : "more")".utf8)
  }

  /// `next` gives the bytes in pieces of `piece`, each but the last one full. The memory of each piece goes before the next
  /// one comes: what the system hands out while it reads and seals would else stay until the whole file is through.
  func seal(part: Int, from next: () throws -> Data, to write: (Data) throws -> Void) throws {
    var number = 0
    var now: Data? = try autoreleasepool { try next() }
    while let piece = now {
      now = try autoreleasepool { () throws -> Data? in
        let after = piece.count == Self.piece ? try next() : Data()
        let box = try AES.GCM.seal(
          piece, using: key, nonce: nonce(part, number),
          authenticating: place(part, number, after.isEmpty))
        try write(box.ciphertext + box.tag)
        return after.isEmpty ? nil : after
      }
      number += 1
    }
  }

  func open(part: Int, _ sealed: Data) throws -> Data {
    let step = Self.piece + Self.tag
    var (opened, number, rest) = (Data(), 0, sealed[...])
    repeat {
      let (now, isLast) = (rest.prefix(step), rest.count <= step)
      guard now.count >= Self.tag else { throw ShareError.unreadable }
      try autoreleasepool {
        opened += try AES.GCM.open(
          AES.GCM.SealedBox(
            nonce: nonce(part, number), ciphertext: now.dropLast(Self.tag),
            tag: now.suffix(Self.tag)
          ), using: key, authenticating: place(part, number, isLast))
      }
      rest = rest.dropFirst(step)
      number += 1
    } while !rest.isEmpty
    return opened
  }
}
