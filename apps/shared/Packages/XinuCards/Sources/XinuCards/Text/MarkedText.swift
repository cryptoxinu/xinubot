import Look
import SwiftUI
import XinuProtocol

/// Characters that a reader cannot see, or that turn the reading direction, drawn as marks. What the owner signs and
/// what a link says must look like what it is.
public enum MarkedText {
  /// The text of a message as it was written, for a copy.
  public static func words(of blocks: [MessageBlock]) -> String {
    blocks.compactMap { if case .text(let block) = $0 { block.text } else { nil } }
      .joined(separator: "\n\n")
  }

  public enum Piece: Equatable, Sendable {
    case plain(String)
    case mark(String)
  }

  public static func pieces(_ text: String) -> [Piece] {
    var result: [Piece] = []
    var plain = ""
    let scalars = Array(text.unicodeScalars)
    for (index, scalar) in scalars.enumerated() {
      if isHidden(scalar), !joinsEmoji(scalars, index) {
        if !plain.isEmpty { result.append(.plain(plain)) }
        plain = ""
        result.append(.mark(name(scalar)))
      } else {
        plain.unicodeScalars.append(scalar)
      }
    }
    if !plain.isEmpty { result.append(.plain(plain)) }
    return result
  }

  public static func hasMarks(_ text: String) -> Bool {
    pieces(text).contains { if case .mark = $0 { true } else { false } }
  }

  public static func attributed(_ text: String) -> AttributedString {
    pieces(text).reduce(into: AttributedString()) { result, piece in
      switch piece {
      case .plain(let text): result += AttributedString(text)
      case .mark(let name):
        var mark = AttributedString("[\(name)]")
        mark.foregroundColor = Tint.danger
        mark.font = .body.monospaced().bold()
        result += mark
      }
    }
  }

  /// The same for a place that has letters only, on one line.
  public static func legible(_ text: String) -> String {
    pieces(text).map { piece in
      switch piece {
      case .plain(let text): text.split(whereSeparator: \.isNewline).joined(separator: " ")
      case .mark(let name): "[\(name)]"
      }
    }
    .joined()
  }

  static func isHidden(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09, 0x0A, 0x0D: false
    case 0xFE00...0xFE0F: true
    case 0xE0100...0xE01EF, 0x115F, 0x1160, 0x3164, 0xFFA0, 0x2800, 0x034F: true
    default:
      switch scalar.properties.generalCategory {
      case .control, .format, .lineSeparator, .paragraphSeparator, .privateUse, .unassigned: true
      default: false
      }
    }
  }

  /// A presentation selector belongs to its picture, never to another selector. ASCII bases need a keycap.
  private static func selectsEmoji(_ scalars: [Unicode.Scalar], _ index: Int) -> Bool {
    guard index > 0, scalars[index].value == 0xFE0F else { return false }
    let base = scalars[index - 1]
    guard base.properties.isEmoji else { return false }
    return !base.isASCII || (index + 1 < scalars.count && scalars[index + 1].value == 0x20E3)
  }

  /// The selector of a picture, the joiner inside a family or a flag, and the tags of regional flags.
  private static func joinsEmoji(_ scalars: [Unicode.Scalar], _ index: Int) -> Bool {
    if selectsEmoji(scalars, index) { return true }
    if scalars[index].value == 0x200D, index > 0, index + 1 < scalars.count {
      let before = scalars[index - 1]
      let after = scalars[index + 1]
      return ((!before.isASCII && before.properties.isEmoji) || selectsEmoji(scalars, index - 1))
        && !after.isASCII && after.properties.isEmoji
    }
    guard (0xE0020...0xE007F).contains(scalars[index].value) else { return false }
    let start = scalars[..<index].lastIndex { !(0xE0020...0xE007F).contains($0.value) }
    guard let start, scalars[start].value == 0x1F3F4 else { return false }
    // A flag has at most six tags.
    return index - start <= 7
  }

  static func name(_ scalar: Unicode.Scalar) -> String {
    switch scalar.value {
    case 0x200B: "zero-width space"
    case 0x200C, 0x200D: "hidden joiner"
    case 0x200E, 0x200F, 0x061C: "direction mark"
    case 0x202A...0x202E, 0x2066...0x2069: "direction change"
    case 0x00AD: "soft hyphen"
    case 0xFEFF: "hidden space"
    default: "hidden U+" + String(scalar.value, radix: 16, uppercase: true)
    }
  }
}

/// A web address as the owner has to see it before it opens.
public struct WebLink: Sendable, Equatable {
  public enum Warning: Sendable, Equatable {
    /// The name mixes alphabets, so that one letter can pass for another.
    case mixedScripts
    /// The name has letters outside the Latin alphabet.
    case otherScript
    case hiddenCharacters
    /// Part of the address before the `@` looks like a name.
    case userPart
    case notEncrypted
  }

  public let address: String
  public let host: String
  public let warnings: [Warning]

  /// Only pages. Every other scheme could start an app or carry a command.
  public static func isAllowed(_ url: URL) -> Bool {
    ["http", "https"].contains(url.scheme?.lowercased() ?? "") && !(url.host() ?? "").isEmpty
  }

  public init(_ url: URL) {
    address = url.absoluteString.removingPercentEncoding ?? url.absoluteString
    let encoded = url.host() ?? ""
    host = Domain.decoded(encoded)
    var found = Domain.warnings(encoded)
    if MarkedText.hasMarks(address) { found.append(.hiddenCharacters) }
    if url.user() != nil { found.append(.userPart) }
    if url.scheme?.lowercased() == "http" { found.append(.notEncrypted) }
    warnings = found
  }
}

public enum Domain {
  public static func warnings(_ host: String) -> [WebLink.Warning] {
    let labels = decoded(host).split(separator: ".")
    let scripts = labels.map { Set($0.unicodeScalars.compactMap(script)) }
    if scripts.contains(where: { $0.count > 1 }) { return [.mixedScripts] }
    return scripts.contains { $0.contains { $0 != "latin" } } ? [.otherScript] : []
  }

  /// The letters behind `xn--`.
  public static func decoded(_ host: String) -> String {
    (host.removingPercentEncoding ?? host).split(separator: ".", omittingEmptySubsequences: false)
      .map { label in
        label.lowercased().hasPrefix("xn--")
          ? punycode(String(label.dropFirst(4))) ?? String(label) : String(label)
      }
      .joined(separator: ".")
  }

  /// Letters that can pass for Latin ones come from these blocks. Digits and signs have no script.
  static func script(_ scalar: Unicode.Scalar) -> String? {
    guard scalar.properties.isAlphabetic else { return nil }
    return switch scalar.value {
    case 0x41...0x24F, 0x1E00...0x1EFF: "latin"
    case 0x370...0x3FF, 0x1F00...0x1FFF: "greek"
    case 0x400...0x52F, 0x1C80...0x1C8F, 0x2DE0...0x2DFF, 0xA640...0xA69F: "cyrillic"
    case 0x3040...0x30FF, 0x3400...0x9FFF, 0xF900...0xFAFF: "east asian"
    default: "block \(scalar.value >> 8)"
    }
  }

  /// RFC 3492.
  static func punycode(_ text: String) -> String? {
    var output: [Unicode.Scalar] = []
    var rest = Substring(text)
    if let dash = text.lastIndex(of: "-") {
      output = Array(text[..<dash].unicodeScalars)
      rest = text[text.index(after: dash)...]
    }
    var (n, i, bias) = (128, 0, 72)
    var digits = rest.lowercased().unicodeScalars.makeIterator()
    var pending = digits.next()
    while pending != nil {
      let old = i
      var (weight, k) = (1, 36)
      while true {
        guard let digit = pending.flatMap(value) else { return nil }
        let (step, tooFar) = digit.multipliedReportingOverflow(by: weight)
        guard !tooFar, i <= Int(Int32.max) - step else { return nil }
        i += step
        pending = digits.next()
        let limit = min(max(k - bias, 1), 26)
        if digit < limit { break }
        weight *= 36 - limit
        guard weight < Int(Int32.max) else { return nil }
        k += 36
      }
      let count = output.count + 1
      bias = adapt(i - old, count, first: old == 0)
      n += i / count
      i %= count
      guard let scalar = Unicode.Scalar(UInt32(clamping: n)) else { return nil }
      output.insert(scalar, at: i)
      i += 1
    }
    return String(String.UnicodeScalarView(output))
  }

  private static func value(_ scalar: Unicode.Scalar) -> Int? {
    switch scalar.value {
    case 0x61...0x7A: Int(scalar.value) - 0x61
    case 0x30...0x39: Int(scalar.value) - 0x30 + 26
    default: nil
    }
  }

  private static func adapt(_ delta: Int, _ count: Int, first: Bool) -> Int {
    var delta = first ? delta / 700 : delta / 2
    delta += delta / count
    var k = 0
    while delta > 455 {
      delta /= 35
      k += 36
    }
    return k + 36 * delta / (delta + 38)
  }
}
