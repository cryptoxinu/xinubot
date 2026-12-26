#if DEBUG
  import SwiftUI

  #if os(macOS)
    import AppKit
  #else
    import UIKit
  #endif

  /// A picture of a view as it stands in a window that nobody sees, one pixel for each point.
  @MainActor
  enum WindowPicture {
    #if os(macOS)
      static func take(_ page: some View, _ scheme: ColorScheme) -> CGImage? {
        let view = NSHostingView(rootView: page)
        let frame = NSRect(origin: .zero, size: view.fittingSize)
        let window = NSWindow(
          contentRect: frame.offsetBy(dx: -9_000, dy: -9_000), styleMask: [.borderless],
          backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        // The field is the system's own and asks the window, not the page, for its colours.
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = view
        window.orderFrontRegardless()
        defer { window.close() }
        // The place where the owner types would blink.
        window.makeFirstResponder(nil)
        RunLoop.main.run(until: .now.addingTimeInterval(0.05))
        view.layoutSubtreeIfNeeded()
        guard
          let picture = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(frame.width.rounded(.up)),
            pixelsHigh: Int(frame.height.rounded(.up)), bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
            bitsPerPixel: 0)
        else { return nil }
        picture.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: picture)
        return picture.retagging(with: .sRGB)?.cgImage
      }
    #else
      static func take(_ page: some View, _ scheme: ColorScheme) -> CGImage? {
        let host = UIHostingController(rootView: page)
        host.safeAreaRegions = []
        let window = UIWindow()
        let room = CGSize(width: 10_000, height: CGFloat.greatestFiniteMagnitude)
        let size = host.sizeThatFits(in: room)
        window.frame = CGRect(x: 0, y: 0, width: size.width, height: size.height.rounded(.up))
        // The field and the menu are the system's own and ask the window, not the page, for their colours.
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.traitOverrides.displayScale = 1
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        RunLoop.main.run(until: .now.addingTimeInterval(0.05))
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        (format.scale, format.preferredRange) = (1, .standard)
        // Tests of a package have no app around them, so the system has no screen to copy: the layers draw themselves.
        return UIGraphicsImageRenderer(size: window.bounds.size, format: format)
          .image { window.layer.render(in: $0.cgContext) }.cgImage
      }
    #endif
  }
#endif
