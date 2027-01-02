import CommonCrypto
import CryptoKit
import Foundation

/// A file that a passphrase opens, in the form of `age` (age-encryption.org/v1): the owner can open it with other programs
/// too, also when there is no Xinu Bot any more (rule 35 of L81).
public struct PassphraseFile: Sendable {
  /// 2 to this power is the work for one try of a passphrase. This is the usual one of `age`: 256 MB for about a second.
  public static let work = 18

  /// Random for each file.
  let salt: Data
  let fileKey: Data
  let nonce: Data
  let work: Int

  public init(work: Int = work) {
    self.init(salt: Self.random(16), fileKey: Self.random(16), nonce: Self.random(16), work: work)
  }
  init(salt: Data, fileKey: Data, nonce: Data, work: Int) {
    (self.salt, self.fileKey, self.nonce, self.work) = (salt, fileKey, nonce, work)
  }

  public func sealed(_ plain: Data, with passphrase: SecretBytes) throws -> Data {
    let key = try Scrypt.key(
      passphrase, salt: Data("age-encryption.org/v1/scrypt".utf8) + salt, work: work)
    let zero = try ChaChaPoly.Nonce(data: Data(count: 12))
    let wrapped = try ChaChaPoly.seal(fileKey, using: key, nonce: zero)
    var head =
      "age-encryption.org/v1\n-> scrypt \(Self.text(salt)) \(work)\n"
      + "\(Self.text(wrapped.ciphertext + wrapped.tag))\n---"
    let mac = HMAC<SHA256>.authenticationCode(
      for: Data(head.utf8), using: derived(info: "header", salt: Data()))
    head += " \(Self.text(Data(mac)))\n"
    return Data(head.utf8) + nonce + (try body(plain))
  }

  /// Pieces of 64 KiB, each with its number and whether it is the last.
  private func body(_ plain: Data) throws -> Data {
    let key = derived(info: "payload", salt: nonce)
    let size = 65_536
    var made = Data(capacity: plain.count + (plain.count / size + 1) * 16)
    var (at, number) = (plain.startIndex, UInt64(0))
    repeat {
      let end = min(at + size, plain.endIndex)
      var count = Data(count: 3)
      withUnsafeBytes(of: number.bigEndian) { count.append(contentsOf: $0) }
      count.append(end == plain.endIndex ? 1 : 0)
      let piece = try ChaChaPoly.seal(
        plain[at..<end], using: key, nonce: ChaChaPoly.Nonce(data: count))
      made += piece.ciphertext + piece.tag
      (at, number) = (end, number + 1)
    } while at < plain.endIndex
    return made
  }

  private func derived(info: String, salt: Data) -> SymmetricKey {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: fileKey), salt: salt, info: Data(info.utf8),
      outputByteCount: 32)
  }
  private static func text(_ bytes: Data) -> String {
    bytes.base64EncodedString().replacing("=", with: "")
  }
  private static func random(_ count: Int) -> Data {
    SymmetricKey(size: SymmetricKeySize(bitCount: count * 8)).withUnsafeBytes { Data($0) }
  }
}

/// scrypt of RFC 7914 with one lane. It costs memory, so that a stolen file cannot be tried many times at once. The
/// system has only its outer part.
enum Scrypt {
  static func key(_ passphrase: SecretBytes, salt: Data, work: Int, blocks: Int = 8) throws
    -> SymmetricKey
  {
    SymmetricKey(data: try bytes(passphrase, salt: salt, work: work, blocks: blocks, count: 32))
  }

  static func bytes(
    _ passphrase: SecretBytes, salt: Data, work: Int, blocks: Int, count: Int
  ) throws -> Data {
    precondition((1...22).contains(work) && blocks > 0)
    var block = try stretched(passphrase, salt, count: 128 * blocks)
    defer { block.wipe() }
    mix(&block, rounds: 1 << work, words: 32 * blocks)
    return try stretched(passphrase, block, count: count)
  }

  private static func stretched(_ passphrase: SecretBytes, _ salt: Data, count: Int) throws -> Data
  {
    var made = Data(count: count)
    let status = made.withUnsafeMutableBytes { made in
      salt.withUnsafeBytes { salt in
        CCKeyDerivationPBKDF(
          CCPBKDFAlgorithm(kCCPBKDF2), passphrase.bytes.bindMemory(to: CChar.self).baseAddress,
          passphrase.count, salt.bindMemory(to: UInt8.self).baseAddress, salt.count,
          CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 1,
          made.bindMemory(to: UInt8.self).baseAddress, count)
      }
    }
    guard status == kCCSuccess else { throw VaultBroken() }
    return made
  }

  private static func mix(_ block: inout Data, rounds: Int, words: Int) {
    let room = UnsafeMutableBufferPointer<UInt32>.allocate(capacity: (rounds + 2) * words)
    defer {
      memset_s(room.baseAddress!, room.count * 4, 0, room.count * 4)
      room.deallocate()
    }
    let table = room.baseAddress!
    var (now, next) = (table + rounds * words, table + (rounds + 1) * words)
    block.withUnsafeBytes { from in
      for i in 0..<words {
        now[i] = UInt32(littleEndian: from.loadUnaligned(fromByteOffset: i * 4, as: UInt32.self))
      }
    }
    for i in 0..<rounds {
      (table + i * words).update(from: now, count: words)
      shuffle(now, into: next, words)
      swap(&now, &next)
    }
    for _ in 0..<rounds {
      let picked = table + (Int(now[words - 16]) & (rounds - 1)) * words
      for i in 0..<words { now[i] ^= picked[i] }
      shuffle(now, into: next, words)
      swap(&now, &next)
    }
    block.withUnsafeMutableBytes { to in
      for i in 0..<words {
        to.storeBytes(of: now[i].littleEndian, toByteOffset: i * 4, as: UInt32.self)
      }
    }
  }

  /// BlockMix: the even blocks of 64 bytes go to the front, the odd ones to the back.
  private static func shuffle(
    _ from: UnsafeMutablePointer<UInt32>, into to: UnsafeMutablePointer<UInt32>, _ words: Int
  ) {
    withUnsafeTemporaryAllocation(of: UInt32.self, capacity: 32) { room in
      let (x, y) = (room.baseAddress!, room.baseAddress! + 16)
      x.initialize(from: from + words - 16, count: 16)
      let blocks = words / 16
      for block in 0..<blocks {
        for i in 0..<16 { x[i] ^= from[block * 16 + i] }
        salsa(x, y)
        let place = block / 2 + (block & 1) * (blocks / 2)
        (to + place * 16).update(from: x, count: 16)
      }
    }
  }

  /// Salsa20 with 8 rounds.
  private static func salsa(_ x: UnsafeMutablePointer<UInt32>, _ y: UnsafeMutablePointer<UInt32>) {
    y.initialize(from: x, count: 16)
    for _ in 0..<4 {
      quarter(x, 0, 4, 8, 12)
      quarter(x, 5, 9, 13, 1)
      quarter(x, 10, 14, 2, 6)
      quarter(x, 15, 3, 7, 11)
      quarter(x, 0, 1, 2, 3)
      quarter(x, 5, 6, 7, 4)
      quarter(x, 10, 11, 8, 9)
      quarter(x, 15, 12, 13, 14)
    }
    for i in 0..<16 { x[i] &+= y[i] }
  }

  @inline(__always)
  private static func quarter(
    _ x: UnsafeMutablePointer<UInt32>, _ a: Int, _ b: Int, _ c: Int, _ d: Int
  ) {
    x[b] ^= turned(x[a] &+ x[d], 7)
    x[c] ^= turned(x[b] &+ x[a], 9)
    x[d] ^= turned(x[c] &+ x[b], 13)
    x[a] ^= turned(x[d] &+ x[c], 18)
  }
  @inline(__always)
  private static func turned(_ value: UInt32, _ by: UInt32) -> UInt32 {
    value << by | value >> (32 - by)
  }
}
