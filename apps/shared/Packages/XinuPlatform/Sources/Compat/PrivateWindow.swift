#if os(macOS)
  import AppKit
  import SwiftUI

  /// Leaves the window that it lies in out of screen captures and recordings until it goes.
  struct PrivateWindow: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Marker() }
    func updateNSView(_ view: NSView, context: Context) {}

    final class Marker: NSView {
      override func viewWillMove(toWindow next: NSWindow?) {
        super.viewWillMove(toWindow: next)
        if let window, window !== next { window.sharingType = .readOnly }
        #if DEBUG
          // The app that draws its own pages would get an empty picture. What it shows is invented.
          if ProcessInfo.processInfo.environment["XINU_PICTURE"] != nil { return }
        #endif
        next?.sharingType = .none
      }
    }
  }
#endif
