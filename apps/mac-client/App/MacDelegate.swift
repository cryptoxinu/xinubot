import AppKit
import SwiftUI

/// The app goes on without its window, so that notices still come. A click in the Dock brings the window back.
@MainActor
final class MacDelegate: NSObject, NSApplicationDelegate {
  #if DEBUG
    /// An app that only takes a picture of itself or runs tests has no place in the Dock and never comes to the front.
    func applicationWillFinishLaunching(_ notification: Notification) {
      let isTested = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
      guard isTested || DemoStart.asked?.picture != nil else { return }
      NSApp.setActivationPolicy(.accessory)
      WindowPicture.alwaysInFront()
    }
  #endif

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

/// The empty toolbar gives the three buttons of the window the height of the header beside them.
struct WindowSetup: NSViewRepresentable {
  let hidesButtons: Bool

  func makeNSView(context: Context) -> NSView { Finder() }

  func updateNSView(_ view: NSView, context: Context) {
    for button in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
      view.window?.standardWindowButton(button)?.isHidden = hidesButtons
    }
  }

  private final class Finder: NSView {
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      guard let window else { return }
      let toolbar = NSToolbar(identifier: "main")
      window.toolbar = toolbar
      window.toolbarStyle = .unified
      window.titlebarSeparatorStyle = .none
      window.titlebarAppearsTransparent = true
      window.titleVisibility = .hidden
    }
  }
}
