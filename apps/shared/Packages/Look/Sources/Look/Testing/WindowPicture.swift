#if DEBUG && os(macOS)
  import AppKit
  import SwiftUI

  /// A picture of a view as it stands in a window that nobody sees, one pixel for each point.
  @MainActor
  enum WindowPicture {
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
  }
#endif
