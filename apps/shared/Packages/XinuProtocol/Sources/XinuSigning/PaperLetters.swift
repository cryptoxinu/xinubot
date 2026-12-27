/// Bytes as letters, five bits each, the first bit first. What is left of the last letter is zero.
enum FiveBits {
  static func split(_ bytes: some Sequence<UInt8>) -> [UInt8] {
    var (letters, held, bits): ([UInt8], UInt32, Int) = ([], 0, 0)
    for byte in bytes {
      held = (held << 8 | UInt32(byte)) & 0xFFF
      bits += 8
      while bits >= 5 {
        bits -= 5
        letters.append(UInt8(held >> bits & 31))
      }
    }
    if bits > 0 { letters.append(UInt8(held << (5 - bits) & 31)) }
    return letters
  }

  /// Nil when the bits that are left over are not zero, so that each value has one form only.
  static func join(_ letters: some Sequence<UInt8>) -> [UInt8]? {
    var (bytes, held, bits): ([UInt8], UInt32, Int) = ([], 0, 0)
    for letter in letters {
      held = (held << 5 | UInt32(letter)) & 0xFFF
      bits += 5
      if bits >= 8 {
        bits -= 8
        bytes.append(UInt8(held >> bits & 255))
      }
    }
    return bits < 5 && held & (1 << bits - 1) == 0 ? bytes : nil
  }
}

/// Base32 of Crockford: no I, L, O or U, which are read or typed wrong.
enum Crockford {
  static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

  static func encode(_ bytes: some Sequence<UInt8>) -> String {
    String(FiveBits.split(bytes).map { alphabet[Int($0)] })
  }
  static func decode(_ text: some StringProtocol) -> [UInt8]? {
    let letters = text.compactMap { alphabet.firstIndex(of: $0).map(UInt8.init) }
    return letters.count == text.count ? FiveBits.join(letters) : nil
  }
}

/// The form in which the program `age` writes its keys (BIP 173).
public enum Bech32 {
  private static let alphabet = Array("qpzry9x8gf2tvdw0s3jn54khce6mua7l")

  public static func encode(_ prefix: String, _ bytes: some Sequence<UInt8>) -> String {
    let data = FiveBits.split(bytes)
    let mark = prefix.utf8.map { $0 >> 5 } + [0] + prefix.utf8.map { $0 & 31 }
    let sum = checksum(mark + data + [UInt8](repeating: 0, count: 6)) ^ 1
    let check = (0..<6).map { UInt8(sum >> (5 * (5 - $0)) & 31) }
    return prefix + "1" + String((data + check).map { alphabet[Int($0)] })
  }

  private static func checksum(_ values: [UInt8]) -> UInt32 {
    let steps: [UInt32] = [0x3b6a_57b2, 0x2650_8e6d, 0x1ea1_19fa, 0x3d42_33dd, 0x2a14_62b3]
    return values.reduce(1) { sum, value in
      let top = sum >> 25
      let next = (sum & 0x1ff_ffff) << 5 ^ UInt32(value)
      return steps.enumerated().reduce(next) { top >> $1.offset & 1 == 1 ? $0 ^ $1.element : $0 }
    }
  }
}
