import Foundation
import UniformTypeIdentifiers

/// A picture that moves goes as it is, and what a camera or an app noted in it is left out. Its frames are copied byte
/// by byte and never drawn anew.
extension Preparation {
  /// Nil for a kind that is not known here, and for a file that is broken.
  static func withoutNotes(_ data: Data, _ type: UTType, orientation: Int) -> Data? {
    switch type {
    case .gif: withoutNotes(gif: data)
    case .png: withoutNotes(png: data, orientation: orientation)
    case .webP: withoutNotes(webP: data, orientation: orientation)
    default: nil
    }
  }

  /// A GIF is a row of blocks. Its remarks, and what an app wrote for itself, are left out, and each picture stays as it
  /// is. Nil when the row is broken.
  static func withoutNotes(gif: Data) -> Data? {
    let bytes = [UInt8](gif)
    var kept: [UInt8] = []
    var at = 0
    func table(_ flags: UInt8) -> Int { flags & 0x80 == 0 ? 0 : 3 << (Int(flags & 7) + 1) }
    /// Past the pieces that follow, each with its length before it.
    func past(_ start: Int) -> Int? {
      var next = start
      while next < bytes.count {
        if bytes[next] == 0 { return next + 1 }
        next += Int(bytes[next]) + 1
      }
      return nil
    }
    guard bytes.count > 13 else { return nil }
    at = 13 + table(bytes[10])
    guard at < bytes.count else { return nil }
    kept += bytes[..<at]
    while at < bytes.count {
      let start = at
      switch bytes[at] {
      case 0x3b: return Data(kept + [0x3b])
      case 0x2c:
        guard at + 10 < bytes.count,
          let end = past(at + 11 + table(bytes[at + 9])), end <= bytes.count
        else { return nil }
        at = end
        kept += bytes[start..<at]
      case 0x21:
        guard at + 2 < bytes.count, let end = past(at + 2) else { return nil }
        at = end
        let isRemark = bytes[start + 1] == 0xfe
        // How often it runs is the one thing of this kind that belongs to the picture.
        let runs = [Array("NETSCAPE2.0".utf8), Array("ANIMEXTS1.0".utf8)]
        let isForeign =
          bytes[start + 1] == 0xff
          && !runs.contains(Array(bytes[start..<end].dropFirst(3).prefix(11)))
        if !isRemark, !isForeign { kept += bytes[start..<at] }
      default: return nil
      }
    }
    // Some programs leave the last byte out.
    return Data(kept + [0x3b])
  }

  /// What a PNG needs to be drawn, and its colours. What it cannot do without begins with a capital letter.
  private static let drawnPNG: Set<String> = [
    "tRNS", "acTL", "fcTL", "fdAT", "cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "cICP", "mDCV", "mDCv",
    "cLLI", "cLLi", "bKGD", "pHYs", "hIST", "sPLT",
  ]

  /// A PNG is a row of chunks: the length, a name of four letters, the bytes and their sum. Nil when the row is broken.
  static func withoutNotes(png: Data, orientation: Int) -> Data? {
    let bytes = [UInt8](png)
    let start: [UInt8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    guard bytes.starts(with: start) else { return nil }
    var kept = start
    var at = start.count
    var needsHeld = orientation != 1
    while at + 12 <= bytes.count {
      let size = bytes[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
      guard size <= bytes.count - at - 12 else { return nil }
      let end = at + 12 + size
      let name = String(decoding: bytes[at + 4..<at + 8], as: UTF8.self)
      if name == "IDAT", needsHeld {
        // How it was held is the one note that the picture needs.
        kept += chunk("eXIf", held(orientation))
        needsHeld = false
      }
      if bytes[at + 4] & 0x20 == 0 || drawnPNG.contains(name) { kept += bytes[at..<end] }
      if name == "IEND" { return Data(kept) }
      at = end
    }
    return nil
  }

  /// A piece of a PNG.
  static func chunk(_ name: String, _ data: [UInt8]) -> [UInt8] {
    let body = Array(name.utf8) + data
    var sum = UInt32.max
    for byte in body {
      sum ^= UInt32(byte)
      for _ in 0..<8 { sum = sum & 1 == 1 ? sum >> 1 ^ 0xedb8_8320 : sum >> 1 }
    }
    return large(data.count) + body + large(Int(~sum))
  }

  /// A WebP is a row of pieces too, with the length after the name and each of an even length. Nil when it is broken.
  static func withoutNotes(webP: Data, orientation: Int) -> Data? {
    let bytes = [UInt8](webP)
    guard bytes.count > 12, bytes.starts(with: Array("RIFF".utf8)),
      Array(bytes[8..<12]) == Array("WEBP".utf8)
    else { return nil }
    let length = small(bytes, 4) + 8
    guard length <= bytes.count else { return nil }
    let drawn: Set<String> = ["VP8X", "VP8 ", "VP8L", "ANIM", "ANMF", "ALPH", "ICCP"]
    let isHeld = orientation != 1
    var kept: [UInt8] = []
    var at = 12
    while at + 8 <= length {
      let size = small(bytes, at + 4)
      let end = at + 8 + size + size % 2
      guard end <= length else { return nil }
      let name = String(decoding: bytes[at..<at + 4], as: UTF8.self)
      if drawn.contains(name) {
        var piece = Array(bytes[at..<end])
        if name == "VP8X", size > 0 {
          // It says which notes follow: 8 for those of the camera, 4 for those of an app.
          piece[8] = piece[8] & ~0x0c | (isHeld ? 8 : 0)
        }
        kept += piece
      }
      at = end
    }
    if isHeld {
      let note = held(orientation)
      kept += Array("EXIF".utf8) + large(note.count).reversed() + note
    }
    return Data(Array("RIFF".utf8) + large(kept.count + 4).reversed() + Array("WEBP".utf8) + kept)
  }

  /// The notes of a camera with one entry: how it was held.
  private static func held(_ orientation: Int) -> [UInt8] {
    [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0]
      + [UInt8(truncatingIfNeeded: orientation), 0, 0, 0, 0, 0, 0]
  }

  /// Four bytes, the largest first.
  private static func large(_ number: Int) -> [UInt8] {
    [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: number >> $0) }
  }

  /// Four bytes, the smallest first.
  private static func small(_ bytes: [UInt8], _ at: Int) -> Int {
    bytes[at..<at + 4].reversed().reduce(0) { $0 << 8 | Int($1) }
  }
}
