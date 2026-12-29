import Foundation

/// The words of a text whose row holds them only as an archived `NSAttributedString`, which is how Messages writes most of
/// them. The archive is a stranger's bytes, and `NSUnarchiver` builds whatever object they name and can take the whole app
/// down. So this reads one thing: the string right at the beginning. Anything of another form is nil, and nothing is guessed.
enum StyledText {
  private static let header = Array("streamtyped".utf8)
  private static let name = Array("NSString".utf8)
  /// The type "bytes with a length", as the archiver writes it.
  private static let bytes: [UInt8] = [0x84, 0x01, 0x2B]
  /// The name of the class stands near the beginning, and the string soon after it.
  private static let nameWithin = 256
  private static let stringWithin = 16

  static func words(_ data: Data) -> String? {
    let all = [UInt8](data)
    guard find(header, in: all, from: 0, within: 4) != nil,
      let named = find(name, in: all, from: 0, within: nameWithin),
      let typed = find(bytes, in: all, from: named + name.count, within: stringWithin)
    else { return nil }
    guard let (length, start) = size(all, typed + bytes.count), length <= all.count - start else {
      return nil
    }
    return String(validating: all[start..<(start + length)], as: UTF8.self)
  }

  /// One byte, or a sign that two or four follow, the smallest first.
  private static func size(_ all: [UInt8], _ at: Int) -> (length: Int, next: Int)? {
    guard at < all.count else { return nil }
    let wide: Int
    switch all[at] {
    case 0..<0x80: return (Int(all[at]), at + 1)
    case 0x81: wide = 2
    case 0x82: wide = 4
    default: return nil
    }
    guard at + wide < all.count else { return nil }
    let length = (1...wide).reduce(0) { $0 | Int(all[at + $1]) << (8 * ($1 - 1)) }
    return (length, at + 1 + wide)
  }

  private static func find(_ part: [UInt8], in all: [UInt8], from: Int, within: Int) -> Int? {
    let last = min(from + within, all.count - part.count)
    guard from <= last else { return nil }
    return (from...last).first { all[$0..<($0 + part.count)].elementsEqual(part) }
  }
}
