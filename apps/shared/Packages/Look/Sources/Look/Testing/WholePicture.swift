#if DEBUG
  import SwiftUI

  extension ImageRenderer {
    /// The picture, drawn into memory at once, or nil when nothing came: in an empty one a test finds nothing wrong.
    /// The view brings its own ground: without one, a bare part of it cannot be told from a part that was not drawn.
    @MainActor public var whole: CGImage? {
      var size = CGSize.zero
      render { drawn, _ in size = drawn }
      return size.height * scale > Self.strip ? joined(size) : drawn
    }

    /// The system draws no very long picture and says nothing, so the view is moved past a window and put together.
    private static var strip: CGFloat { 2_000 }

    @MainActor private func joined(_ size: CGSize) -> CGImage? {
      let height = (size.height * scale).rounded(.up)
      guard let context = Self.canvas(Int((size.width * scale).rounded(.up)), Int(height)) else {
        return nil
      }
      // The last window ends with the view, over a part of the one before: the phone draws none that is nearly bare.
      let last = height - Self.strip
      for top in Array(stride(from: 0, to: last, by: Self.strip)) + [last] {
        let part = ImageRenderer<AnyView>(
          content: AnyView(
            content.frame(width: size.width, height: size.height, alignment: .top)
              .offset(y: -top / scale)
              .frame(width: size.width, height: Self.strip / scale, alignment: .top).clipped()))
        part.scale = scale
        guard let image = part.drawn else { return nil }
        // The first row of the picture is the last one of the context.
        context.draw(
          image,
          in: CGRect(
            x: 0, y: height - top - CGFloat(image.height), width: CGFloat(image.width),
            height: CGFloat(image.height)))
      }
      return context.makeImage()
    }

    /// A simulator that has just started gives clear pictures while it builds its shaders, so it is asked again.
    @MainActor private var drawn: CGImage? {
      guard paints else { return nil }
      for _ in 0..<8 {
        if let picture = cgImage.flatMap(Self.filled) { return picture }
      }
      return nil
    }

    /// For a view that paints nothing the system gives the last picture of the same size again. On memory of its own the
    /// view is what it is.
    @MainActor private var paints: Bool {
      let scale = scale
      var isFilled = false
      render { size, draw in
        let (width, height) = (size.width * scale, size.height * scale)
        guard let context = Self.canvas(Int(width.rounded(.up)), Int(height.rounded(.up))) else {
          return
        }
        context.scaleBy(x: scale, y: scale)
        draw(context)
        isFilled = Self.isFilled(context)
      }
      return isFilled
    }

    private static func filled(_ image: CGImage) -> CGImage? {
      guard let context = canvas(image.width, image.height) else { return nil }
      context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return isFilled(context) ? context.makeImage() : nil
    }

    private static func isFilled(_ context: CGContext) -> Bool {
      let count = context.width * context.height
      guard let pixels = context.data?.bindMemory(to: UInt32.self, capacity: count) else {
        return false
      }
      return UnsafeBufferPointer(start: pixels, count: count).contains { $0 != 0 }
    }

    private static func canvas(_ width: Int, _ height: Int) -> CGContext? {
      let context = CGColorSpace(name: CGColorSpace.sRGB).flatMap {
        CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: $0, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      }
      // The memory may hold what was drawn before, which shows through every clear part.
      context?.clear(CGRect(x: 0, y: 0, width: width, height: height))
      return context
    }
  }
#endif
