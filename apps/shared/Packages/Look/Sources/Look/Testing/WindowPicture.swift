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
    static func take(_ page: some View, _ scheme: ColorScheme) -> CGImage? {
      let window = Hidden(page, scheme)
      defer { window.close() }
      RunLoop.main.run(until: .now.addingTimeInterval(0.05))
      return window.picture()
    }

    /// Once all that the page reads has come and it looks the same for half a second. One that never rests is taken as it
    /// stands after a while.
    static func settled(
      _ page: some View, _ scheme: ColorScheme, once isThere: () -> Bool
    ) async -> CGImage? {
      let window = Hidden(page, scheme)
      defer { window.close() }
      var image: CGImage?
      var before: Data?
      var alike = 0
      for _ in 0..<150 where alike < 5 {
        try? await Task.sleep(for: .milliseconds(100))
        guard isThere() else { continue }
        image = window.picture()
        let now = image?.dataProvider?.data as Data?
        alike = now == before ? alike + 1 : 0
        before = now
      }
      return image
    }

    #if os(macOS)
      @MainActor private struct Hidden {
        private let window: NSWindow
        private let view: NSView

        init(_ page: some View, _ scheme: ColorScheme) {
          view = NSHostingView(rootView: page)
          let frame = NSRect(origin: .zero, size: view.fittingSize)
          window = NSWindow(
            contentRect: frame.offsetBy(dx: -9_000, dy: -9_000), styleMask: [.borderless],
            backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          // The field is the system's own and asks the window, not the page, for its colours.
          window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
          window.contentView = view
          window.orderFrontRegardless()
          // The place where the owner types would blink.
          window.makeFirstResponder(nil)
        }

        func close() { window.close() }

        func picture() -> CGImage? {
          window.makeFirstResponder(nil)
          view.layoutSubtreeIfNeeded()
          guard
            let picture = NSBitmapImageRep(
              bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width.rounded(.up)),
              pixelsHigh: Int(view.bounds.height.rounded(.up)), bitsPerSample: 8,
              samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
              bytesPerRow: 0, bitsPerPixel: 0)
          else { return nil }
          picture.size = view.bounds.size
          view.cacheDisplay(in: view.bounds, to: picture)
          return picture.retagging(with: .sRGB)?.cgImage
        }
      }
    #else
      @MainActor private struct Hidden {
        private let window = UIWindow()
        private let host: UIViewController

        init(_ page: some View, _ scheme: ColorScheme) {
          let host = UIHostingController(rootView: page)
          self.host = host
          host.safeAreaRegions = []
          let room = CGSize(width: 10_000, height: CGFloat.greatestFiniteMagnitude)
          let size = host.sizeThatFits(in: room)
          window.frame = CGRect(x: 0, y: 0, width: size.width, height: size.height.rounded(.up))
          // The field and the menu are the system's own and ask the window, not the page, for their colours.
          window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
          window.traitOverrides.displayScale = 1
          window.rootViewController = host
          window.isHidden = false
        }

        func close() { window.isHidden = true }

        func picture() -> CGImage? {
          host.view.layoutIfNeeded()
          let format = UIGraphicsImageRendererFormat()
          (format.scale, format.preferredRange) = (1, .standard)
          // Tests of a package have no app around them, so the system has no screen to copy: the layers draw themselves.
          return UIGraphicsImageRenderer(size: window.bounds.size, format: format)
            .image { window.layer.render(in: $0.cgContext) }.cgImage
        }
      }
    #endif
  }
#endif
