#if DEBUG
  import SwiftUI

  extension ImageRenderer {
    /// The picture, drawn into memory at once. A simulator that has just started gives clear pictures while it builds
    /// its shaders, and in an empty one a test finds nothing wrong. So the view has to have an opaque ground, and a
    /// picture counts only when that ground is there.
    @MainActor public var whole: CGImage? {
      for _ in 0..<8 {
        if let picture = cgImage.flatMap(Self.opaque) { return picture }
      }
      return nil
    }

    static func opaque(_ image: CGImage) -> CGImage? {
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(
          data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
          bytesPerRow: image.width * 4, space: space,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return nil }
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      guard let bytes = context.data?.assumingMemoryBound(to: UInt8.self), bytes[3] == 255 else {
        return nil
      }
      return context.makeImage()
    }
  }
#endif
