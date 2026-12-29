import Foundation

#if canImport(CryptoKit)
  import CryptoKit

  enum SHA {
    static func hex(_ data: Data) -> String {
      SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
  }
#else
  /// Only for the tests on a computer without CryptoKit.
  enum SHA {
    static func hex(_ data: Data) -> String {
      let k = primes(64).map { fraction(cbrt(Double($0)), $0, 3) }
      var h = primes(8).map { fraction(Double($0).squareRoot(), $0, 2) }
      var bytes = [UInt8](data) + [0x80]
      while bytes.count % 64 != 56 { bytes.append(0) }
      withUnsafeBytes(of: UInt64(data.count * 8).bigEndian) { bytes += $0 }
      func turn(_ x: UInt32, _ n: UInt32) -> UInt32 { x >> n | x << (32 - n) }
      for block in stride(from: 0, to: bytes.count, by: 64) {
        var w = (0..<16).map { i in
          (0..<4).reduce(UInt32(0)) { $0 << 8 | UInt32(bytes[block + i * 4 + $1]) }
        }
        for i in 16..<64 {
          let (a, b) = (w[i - 15], w[i - 2])
          let s0 = turn(a, 7) ^ turn(a, 18) ^ (a >> 3)
          let s1 = turn(b, 17) ^ turn(b, 19) ^ (b >> 10)
          w.append(w[i - 16] &+ s0 &+ w[i - 7] &+ s1)
        }
        var v = h
        for i in 0..<64 {
          let s1 = turn(v[4], 6) ^ turn(v[4], 11) ^ turn(v[4], 25)
          let one = v[7] &+ s1 &+ ((v[4] & v[5]) ^ (~v[4] & v[6])) &+ k[i] &+ w[i]
          let s0 = turn(v[0], 2) ^ turn(v[0], 13) ^ turn(v[0], 22)
          let two = s0 &+ ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]))
          v = [one &+ two, v[0], v[1], v[2], v[3] &+ one, v[4], v[5], v[6]]
        }
        for i in 0..<8 { h[i] = h[i] &+ v[i] }
      }
      return h.map { String(format: "%08x", $0) }.joined()
    }
    private static func primes(_ count: Int) -> [Int] {
      var found: [Int] = []
      var n = 2
      while found.count < count {
        if !found.contains(where: { n % $0 == 0 }) { found.append(n) }
        n += 1
      }
      return found
    }
    /// The first 32 bits behind the point.
    private static func fraction(_ root: Double, _ n: Int, _ power: Int) -> UInt32 {
      UInt32(truncatingIfNeeded: Int64((root - root.rounded(.down)) * 4_294_967_296))
    }
  }
#endif
