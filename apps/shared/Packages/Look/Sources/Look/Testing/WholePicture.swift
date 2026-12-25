#if DEBUG
  import SwiftUI

  extension ImageRenderer {
    /// The picture, drawn into memory at once, or nil when nothing came: in an empty one a test finds nothing wrong. A
    /// simulator that has just started gives clear pictures while it builds its shaders, so it is asked again.
    @MainActor public var whole: CGImage? {
      // What is too long comes back empty too, without a word, so it is drawn smaller.
      var length: CGFloat = 0
      render { size, _ in length = max(size.width, size.height) }
      if length * scale > Self.longest { scale = Self.longest / length }
      for _ in 0..<8 {
        if let picture = cgImage.flatMap(Self.drawn) { return picture }
      }
      return nil
    }

    private static var longest: CGFloat { 8_000 }

    static func drawn(_ image: CGImage) -> CGImage? {
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(
          data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
          bytesPerRow: image.width * 4, space: space,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return nil }
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      let count = image.width * image.height
      guard let pixels = context.data?.bindMemory(to: UInt32.self, capacity: count),
        UnsafeBufferPointer(start: pixels, count: count).contains(where: { $0 != 0 })
      else { return nil }
      return context.makeImage()
    }
  }
#endif
