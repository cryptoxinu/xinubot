import Foundation

/// How a value may stand in a text: as it is, as an address, a page or a program writes it, as base64 or hex, and broken
/// up by spaces, dashes or lines. What is written in signs of an address, a page or a program is read first.
struct Spellings {
  /// A shorter one is a part of many longer words by chance, so it counts only as a word of its own.
  static let shortest = 6
  /// A text in a text in a text: as often its signs are read.
  private static let rounds = 4

  private let whole: [[UInt8]]
  private let bare: Set<[UInt8]>
  /// The signs of base64 that say nothing but this value, for each of the three places where it can begin.
  private let packed: [Packed]
  private let hex: [UInt8]
  private let isShort: Bool

  private struct Packed {
    let signs: [UInt8]
    /// Whether the sign before it and the one after it hold a part of it.
    let before: Bool
    let after: Bool
  }

  init(bytes: [UInt8]) {
    let text = String(decoding: bytes, as: UTF8.self)
    let read = Self.read(bytes)
    let gapless = bytes.filter { !Self.isGap($0) }.map(Self.lower)
    isShort = gapless.count < Self.shortest
    bare = Set([gapless, read.filter { !Self.isGap($0) }.map(Self.lower)].filter { !$0.isEmpty })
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
    let base64 = Data(bytes).base64EncodedString()
    hex = bytes.flatMap { [Self.digit($0 >> 4), Self.digit($0 & 15)] }
    let all = [
      text, text.replacing(" ", with: "+"), address, address.replacing("%20", with: "+"), strict,
      html, html.replacing("'", with: "&#39;"), json, json.replacing("/", with: "\\/"), base64,
      base64.replacing("=", with: ""),
    ]
    whole = Set((all.map { Array($0.utf8) } + [read, hex]).filter { !$0.isEmpty })
      .map { $0.map(Self.lower) }
    packed = (0..<3).map { offset in
      let signs = Data([UInt8](repeating: 0, count: offset) + bytes).base64EncodedString().utf8
      let (first, last) = (offset * 8, (offset + bytes.count) * 8)
      return Packed(
        signs: Array(Array(signs)[(first + 5) / 6..<max((first + 5) / 6, last / 6)]),
        before: first % 6 != 0, after: last % 6 != 0)
    }
  }

  /// From the first to the last, none over another.
  func ranges(in text: [UInt8]) -> [Range<Int>] {
    var hits: [Range<Int>] = []
    var view = View(bytes: text, at: text.indices.map { $0..<$0 + 1 })
    for round in 0...Self.rounds {
      hits += found(in: view)
      let next = round < Self.rounds ? Self.reading(view) : nil
      guard let next else { break }
      view = next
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

  /// A text as it reads, and where each byte of it stands in the text that came.
  private struct View {
    var bytes: [UInt8]
    var at: [Range<Int>]

    func place(_ hit: Range<Int>) -> Range<Int> {
      at[hit.lowerBound].lowerBound..<at[hit.upperBound - 1].upperBound
    }
    func only(_ keeps: (Int) -> Bool) -> View {
      let left = bytes.indices.filter(keeps)
      return View(bytes: left.map { bytes[$0] }, at: left.map { at[$0] })
    }
  }

  private func found(in view: View) -> [Range<Int>] {
    let low = View(bytes: view.bytes.map(Self.lower), at: view.at)
    let words = whole.flatMap { Self.find($0, in: low.bytes) }
      .filter { !isShort || Self.isWord($0, in: low.bytes) }
    var hits = words.map(low.place)
    guard !isShort else { return hits }
    let gapless = low.only { !Self.isGap(low.bytes[$0]) }
    hits += bare.flatMap { Self.find($0, in: gapless.bytes) }.map(gapless.place)
    hits += inBase64(view)
    let digits = low.only { !Self.isBetweenHex($0, in: low.bytes) }
    hits += Self.find(hex, in: digits.bytes).map(digits.place)
    return hits
  }

  private func inBase64(_ view: View) -> [Range<Int>] {
    var lines = view.only { !Self.isSpace(view.bytes[$0]) }
    // Both alphabets are one here.
    lines.bytes = lines.bytes.map { $0 == 0x2d ? 0x2b : $0 == 0x5f ? 0x2f : $0 }
    let isSign = { (i: Int) in lines.bytes.indices.contains(i) && Self.isBase64(lines.bytes[i]) }
    return packed.flatMap { one in
      Self.find(one.signs, in: lines.bytes).map { hit in
        var (from, to) = (hit.lowerBound, hit.upperBound)
        if one.before, isSign(from - 1) { from -= 1 }
        if one.after, isSign(to) { to += 1 }
        while to < min(lines.bytes.count, hit.upperBound + 3), lines.bytes[to] == 0x3d { to += 1 }
        return lines.place(from..<to)
      }
    }
  }

  // MARK: Signs that stand for others

  private static let names: [String: UInt32] = [
    "amp": 0x26, "lt": 0x3c, "gt": 0x3e, "quot": 0x22, "apos": 0x27, "nbsp": 0x20, "excl": 0x21,
    "num": 0x23, "dollar": 0x24, "percnt": 0x25, "lpar": 0x28, "rpar": 0x29, "ast": 0x2a,
    "midast": 0x2a, "plus": 0x2b, "comma": 0x2c, "period": 0x2e, "sol": 0x2f, "colon": 0x3a,
    "semi": 0x3b, "equals": 0x3d, "quest": 0x3f, "commat": 0x40, "lsqb": 0x5b, "lbrack": 0x5b,
    "bsol": 0x5c, "rsqb": 0x5d, "rbrack": 0x5d, "Hat": 0x5e, "lowbar": 0x5f, "grave": 0x60,
    "lcub": 0x7b, "lbrace": 0x7b, "vert": 0x7c, "verbar": 0x7c, "rcub": 0x7d, "rbrace": 0x7d,
    "Tab": 0x09, "NewLine": 0x0a,
  ]

  /// The value read as often as a text is, for one in which such signs stand themselves.
  private static func read(_ bytes: [UInt8]) -> [UInt8] {
    var view = View(bytes: bytes, at: bytes.indices.map { $0..<$0 + 1 })
    for _ in 0..<rounds {
      guard let next = reading(view) else { break }
      view = next
    }
    return view.bytes
  }

  /// Nil when there is nothing to read in it.
  private static func reading(_ view: View) -> View? {
    var out = View(bytes: [], at: [])
    var isChanged = false
    var i = 0
    while i < view.bytes.count {
      let found = sign(at: i, in: view.bytes)
      let next = i + (found?.length ?? 1)
      let from = view.at[i].lowerBound..<view.at[next - 1].upperBound
      for byte in found?.bytes ?? [view.bytes[i]] {
        out.bytes.append(byte)
        out.at.append(from)
      }
      isChanged = isChanged || found != nil
      i = next
    }
    return isChanged ? out : nil
  }

  private static func sign(at i: Int, in text: [UInt8]) -> (bytes: [UInt8], length: Int)? {
    switch text[i] {
    case 0x25:  // %41
      return number(text, i + 1, digits: 2, exact: true).map { ([UInt8($0.value)], 3) }
    case 0x26: return entity(at: i, in: text)
    case 0x5c: return escape(at: i, in: text)
    default: return nil
    }
  }

  private static func escape(at i: Int, in text: [UInt8]) -> (bytes: [UInt8], length: Int)? {
    guard i + 1 < text.count else { return nil }
    switch text[i + 1] {
    case 0x6e: return ([0x0a], 2)
    case 0x72: return ([0x0d], 2)
    case 0x74: return ([0x09], 2)
    case 0x22, 0x27, 0x2f, 0x5c: return ([text[i + 1]], 2)
    case 0x78:  // \x41
      return number(text, i + 2, digits: 2, exact: true).map { ([UInt8($0.value)], 4) }
    case 0x55:  // the same with eight digits
      return number(text, i + 2, digits: 8, exact: true).flatMap { character($0.value, 10) }
    case 0x75:
      if i + 2 < text.count, text[i + 2] == 0x7b {  // \u{41}
        guard let found = number(text, i + 3, digits: 6), i + 3 + found.length < text.count,
          text[i + 3 + found.length] == 0x7d
        else { return nil }
        return character(found.value, 4 + found.length)
      }
      guard let first = number(text, i + 2, digits: 4, exact: true)?.value else { return nil }
      if (0xd800..<0xdc00).contains(first), i + 7 < text.count, text[i + 6] == 0x5c,
        text[i + 7] == 0x75, let second = number(text, i + 8, digits: 4, exact: true)?.value,
        (0xdc00..<0xe000).contains(second)
      {
        return character(0x10000 + (first - 0xd800) << 10 + (second - 0xdc00), 12)
      }
      return character(first, 6)
    case 0x30...0x33:  // \101
      let digits = text[(i + 1)..<min(i + 4, text.count)]
      guard digits.count == 3, digits.allSatisfy({ (0x30...0x37).contains($0) }) else { return nil }
      return ([digits.reduce(UInt8(0)) { $0 << 3 | ($1 - 0x30) }], 4)
    default: return nil
    }
  }

  private static func entity(at i: Int, in text: [UInt8]) -> (bytes: [UInt8], length: Int)? {
    guard i + 1 < text.count else { return nil }
    var end = i + 1
    var code: UInt32?
    if text[end] == 0x23 {
      end += 1
      let isHex = end < text.count && lower(text[end]) == 0x78
      if isHex { end += 1 }
      guard let found = number(text, end, digits: 8, base: isHex ? 16 : 10) else { return nil }
      (code, end) = (found.value, end + found.length)
    } else {
      while end < text.count, end < i + 10, isLetter(text[end]) { end += 1 }
      code = names[String(decoding: text[(i + 1)..<end], as: UTF8.self)]
      // A name alone can be the next part of an address.
      guard end < text.count, text[end] == 0x3b else { return nil }
    }
    guard let code else { return nil }
    if end < text.count, text[end] == 0x3b { end += 1 }
    return character(code == 0xa0 ? 0x20 : code, end - i)
  }

  private static func character(_ code: UInt32, _ length: Int) -> (bytes: [UInt8], length: Int)? {
    Unicode.Scalar(code).map { (Array(String(Character($0)).utf8), length) }
  }

  private static func number(
    _ text: [UInt8], _ start: Int, digits most: Int, base: UInt32 = 16, exact: Bool = false
  ) -> (value: UInt32, length: Int)? {
    var (value, length) = (UInt64(0), 0)
    while length < most, start + length < text.count, let digit = worth(text[start + length]),
      digit < base
    {
      value = value * UInt64(base) + UInt64(digit)
      length += 1
    }
    guard length > 0, !exact || length == most, let small = UInt32(exactly: value) else {
      return nil
    }
    return (small, length)
  }

  // MARK: Bytes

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
      text.indices.contains(i) && (text[i] >= 0x80 || isDigit(text[i]) || isLetter(text[i]))
    }
    return !isPart(hit.lowerBound - 1) && !isPart(hit.upperBound)
  }
  /// What stands between the pairs of hex: `41:42`, `41 42`, `0x41, 0x42`.
  private static func isBetweenHex(_ i: Int, in low: [UInt8]) -> Bool {
    if isSpace(low[i]) || [0x2c, 0x2d, 0x3a].contains(low[i]) { return true }
    if low[i] == 0x30 { return i + 1 < low.count && low[i + 1] == 0x78 }
    return low[i] == 0x78 && i > 0 && low[i - 1] == 0x30
  }
  private static func isSpace(_ c: UInt8) -> Bool { [0x09, 0x0a, 0x0d, 0x20].contains(c) }
  private static func isGap(_ c: UInt8) -> Bool { isSpace(c) || c == 0x2d || c == 0x2e }
  private static func isDigit(_ c: UInt8) -> Bool { (0x30...0x39).contains(c) }
  private static func isLetter(_ c: UInt8) -> Bool { (0x61...0x7a).contains(lower(c)) }
  private static func isBase64(_ c: UInt8) -> Bool {
    isDigit(c) || isLetter(c) || c == 0x2b || c == 0x2f
  }
  private static func lower(_ c: UInt8) -> UInt8 { (0x41...0x5a).contains(c) ? c + 32 : c }
  private static func digit(_ n: UInt8) -> UInt8 { n < 10 ? 0x30 + n : 0x57 + n }
  private static func worth(_ c: UInt8) -> UInt32? {
    if isDigit(c) { return UInt32(c - 0x30) }
    let low = lower(c)
    return (0x61...0x66).contains(low) ? UInt32(low - 0x57) : nil
  }
}
