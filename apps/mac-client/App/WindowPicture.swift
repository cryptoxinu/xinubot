#if DEBUG
  import AppKit

  /// Takes a picture of the app's own window for the comparison with the design, and quits. The window stays behind
  /// all others and never takes the keyboard.
  struct WindowPicture {
    private let file: URL
    private let size: CGSize
    private let wait: Duration

    init?(_ environment: [String: String]) {
      guard let path = environment["XINU_PICTURE"] else { return nil }
      file = URL(filePath: path)
      let sides = (environment["XINU_SIZE"] ?? "1280x800").split(separator: "x").compactMap {
        Double($0)
      }
      guard sides.count == 2 else { return nil }
      size = CGSize(width: sides[0], height: sides[1])
      wait = .milliseconds(environment["XINU_WAIT"].flatMap(Int.init) ?? 1500)
    }

    @MainActor func take() async {
      guard let window = NSApp.windows.first(where: { $0.contentView != nil && $0.isVisible })
      else { return NSApp.terminate(nil) }
      window.setContentSize(size)
      window.orderBack(nil)
      try? await Task.sleep(for: wait)
      // A sheet is a window of its own, and it is what the picture is about.
      if let image = Self.image(of: window.attachedSheet ?? window),
        let picture = NSBitmapImageRep(cgImage: image).converting(
          to: .sRGB, renderingIntent: .relativeColorimetric),
        let data = picture.representation(using: .png, properties: [:])
      {
        try? data.write(to: file)
      }
      NSApp.terminate(nil)
    }

    /// The window behind the others is drawn as the one in front: its glass and its three buttons depend on that.
    @MainActor static func alwaysInFront() {
      let yes: @convention(block) (NSWindow) -> Bool = { _ in true }
      for name in ["isKeyWindow", "isMainWindow", "hasKeyAppearance", "hasMainAppearance"] {
        if let method = class_getInstanceMethod(NSWindow.self, Selector((name))) {
          method_setImplementation(method, imp_implementationWithBlock(yes))
        }
      }
    }

    /// The system lets an app picture its own windows without asking, but only through a call that new SDKs hide.
    @MainActor private static func image(of window: NSWindow) -> CGImage? {
      typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
      let anywhere = UnsafeMutableRawPointer(bitPattern: -2)
      guard let symbol = dlsym(anywhere, "CGWindowListCreateImage") else { return nil }
      let including: UInt32 = 1 << 3
      let withoutShadow: UInt32 = 1
      let sharp: UInt32 = 1 << 3
      return unsafeBitCast(symbol, to: Take.self)(
        .null, including, UInt32(window.windowNumber), withoutShadow | sharp)?.takeRetainedValue()
    }
  }
#endif
