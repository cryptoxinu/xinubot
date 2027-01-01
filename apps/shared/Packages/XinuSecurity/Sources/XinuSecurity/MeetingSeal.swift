import CryptoKit
import Foundation

/// Closes what was heard in a meeting, with a key made of the one that seals the store: whoever has that one has both, and
/// when it goes nothing opens the sound any more.
public struct MeetingSeal: Sendable {
  private let key: SymmetricKey

  public init(_ store: Data) {
    key = HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: store), info: Data("xinu-bot meetings".utf8),
      outputByteCount: 32)
  }

  public func seal(_ data: Data) throws -> Data { try ChaChaPoly.seal(data, using: key).combined }
  public func open(_ data: Data) throws -> Data {
    try ChaChaPoly.open(ChaChaPoly.SealedBox(combined: data), using: key)
  }
}
