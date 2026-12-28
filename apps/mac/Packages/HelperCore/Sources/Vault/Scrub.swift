import Foundation
import XinuProtocol
import XinuVaultBox

extension VaultSealer {
  /// Takes every value that this run was given out of texts that it is about to read (R-319).
  func scrub(_ p: VaultScrubParams) throws -> VaultScrubResult {
    guard let given = releases.given(to: p.run) else {
      throw HelperFailure(.notFound, "nobody here knows what this run was given")
    }
    var found = 0
    let texts = p.texts.map { text in
      var bytes = Array(text.utf8)
      for one in given {
        let hits = Spellings(one.value).ranges(in: bytes)
        guard !hits.isEmpty else { continue }
        found += hits.count
        let words = Array("[vault: \(one.title)]".utf8)
        for hit in hits.reversed() { bytes.replaceSubrange(hit, with: words) }
      }
      return String(decoding: bytes, as: UTF8.self)
    }
    return .init(texts: texts, found: found)
  }
}

/// How a value may stand in a text: as it is, as an address or a page writes it, and broken up by spaces, dashes or lines.
struct Spellings {
  /// A shorter one is a part of many longer words by chance, so it counts only as a word of its own.
  static let shortest = 6

  private let whole: [[UInt8]]
  private let bare: [UInt8]
  private let isShort: Bool

  init(_ value: SecretBytes) {
    let bytes = Array(value.bytes)
    let text = String(decoding: bytes, as: UTF8.self)
    bare = bytes.filter { !Self.isGap($0) }.map(Self.lower)
    isShort = bare.count < Self.shortest
    let plain = CharacterSet(
      charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
    let address = text.addingPercentEncoding(withAllowedCharacters: plain) ?? text
    let strict =
      text.addingPercentEncoding(
        withAllowedCharacters: .alphanumerics.intersection(
          .init(
            charactersIn: "\u{0}"..."\u{7f}"))) ?? text
    let html = text.replacing("&", with: "&amp;").replacing("<", with: "&lt;")
      .replacing(">", with: "&gt;").replacing("\"", with: "&quot;")
    let json = text.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"")
    let all = [
      text, address, address.replacing("%20", with: "+"), strict, html,
      html.replacing("'", with: "&#39;"), json, json.replacing("/", with: "\\/"),
      Data(bytes).base64EncodedString(), Data(bytes).base64EncodedString().replacing("=", with: ""),
    ]
    whole = Set(all.filter { !$0.isEmpty }).map { $0.utf8.map(Self.lower) }
  }

  /// From the first to the last, none over another.
  func ranges(in text: [UInt8]) -> [Range<Int>] {
    let low = text.map(Self.lower)
    var hits = whole.flatMap { Self.find($0, in: low) }
      .filter { !isShort || Self.isWord($0, in: low) }
    if !isShort {
      let at = low.indices.filter { !Self.isGap(low[$0]) }
      hits += Self.find(bare, in: at.map { low[$0] }).map {
        at[$0.lowerBound]..<at[$0.upperBound - 1] + 1
      }
    }
    var out: [Range<Int>] = []
    for hit in hits.sorted(by: { $0.lowerBound < $1.lowerBound }) {
      if let last = out.last, hit.lowerBound < last.upperBound {
        out[out.count - 1] = last.lowerBound..<max(last.upperBound, hit.upperBound)
      } else {
        out.append(hit)
      }
    }
    return out
  }

  private static func find(_ one: [UInt8], in text: [UInt8]) -> [Range<Int>] {
    guard let first = one.first, text.count >= one.count else { return [] }
    var out: [Range<Int>] = []
    var i = 0
    while i <= text.count - one.count {
      if text[i] == first, text[i..<i + one.count].elementsEqual(one) {
        out.append(i..<i + one.count)
        i += one.count
      } else {
        i += 1
      }
    }
    return out
  }
  private static func isWord(_ hit: Range<Int>, in text: [UInt8]) -> Bool {
    let isPart = { (i: Int) in
      text.indices.contains(i)
        && (text[i] >= 0x80 || (0x30...0x39).contains(text[i]) || (0x61...0x7a).contains(text[i]))
    }
    return !isPart(hit.lowerBound - 1) && !isPart(hit.upperBound)
  }
  private static func isGap(_ c: UInt8) -> Bool {
    [0x09, 0x0a, 0x0d, 0x20, 0x2d, 0x2e].contains(c)
  }
  private static func lower(_ c: UInt8) -> UInt8 { (0x41...0x5a).contains(c) ? c + 32 : c }
}
