import XCTest

extension XCUIScreenshot {
  /// How far words stand out from their ground in this picture, as WCAG counts it: 1 is not at all, 21 is black on white.
  /// The light that most of the frame has is the ground. Edges of letters are half clear, so it is measured where the
  /// words are strongest, and a few pixels alone do not count.
  func contrast(in frame: CGRect) -> Double? {
    guard let picture = image.cgImage else { return nil }
    let part = frame.applying(CGAffineTransform(scaleX: image.scale, y: image.scale)).integral
    guard let words = picture.cropping(to: part), let space = CGColorSpace(name: CGColorSpace.sRGB)
    else { return nil }
    var bytes = [UInt8](repeating: 0, count: words.width * words.height * 4)
    let isDrawn = bytes.withUnsafeMutableBytes { buffer in
      let context = CGContext(
        data: buffer.baseAddress, width: words.width, height: words.height, bitsPerComponent: 8,
        bytesPerRow: words.width * 4, space: space,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      context?.draw(words, in: CGRect(x: 0, y: 0, width: words.width, height: words.height))
      return context != nil
    }
    guard isDrawn else { return nil }
    let lights = stride(from: 0, to: bytes.count, by: 4).map { at in
      0.2126 * Self.light(bytes[at]) + 0.7152 * Self.light(bytes[at + 1])
        + 0.0722 * Self.light(bytes[at + 2])
    }
    let alike = Dictionary(grouping: lights) { ($0 * 100).rounded() }
    guard let ground = alike.values.max(by: { $0.count < $1.count })?.first else { return nil }
    let ratios = lights.map { (max($0, ground) + 0.05) / (min($0, ground) + 0.05) }
    return ratios.sorted(by: >).dropFirst(20).first
  }

  private static func light(_ part: UInt8) -> Double {
    let part = Double(part) / 255
    return part <= 0.04045 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4)
  }
}
