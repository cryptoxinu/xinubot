import AppKit
import Look
import SwiftUI

/// A small window over all others that takes the keyboard and leaves the app that the owner is in where it is.
@MainActor
final class FloatingPanel: NSObject, NSWindowDelegate {
  private final class Panel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
  }

  /// Something else took the keyboard from it.
  private let onResign: () -> Void
  private var panel: Panel?

  init(onResign: @escaping () -> Void = {}) {
    self.onResign = onResign
    super.init()
  }

  #if DEBUG
    /// In a test nothing shows up on the screen of whoever runs it.
    static var isUnseen = false
  #endif

  var isShown: Bool { panel?.isVisible == true }
  var hasKeyboard: Bool { panel?.isKeyWindow == true }
  func takeKeyboard() { panel?.makeKeyAndOrderFront(nil) }
  /// For the tests, which look at what stands in it.
  var window: NSWindow? { panel }

  /// `top` is the middle of its upper edge.
  func show(_ content: some View, named name: String, top: NSPoint, on screen: NSScreen?) {
    close()
    let panel = Panel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
      defer: false)
    panel.isReleasedWhenClosed = false
    panel.isRestorable = false
    panel.level = .statusBar
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.hidesOnDeactivate = false
    panel.setAccessibilityTitle(name)
    let host = NSHostingController(rootView: content.panelShape())
    host.sizingOptions = .preferredContentSize
    panel.contentViewController = host
    host.view.layoutSubtreeIfNeeded()
    let size = host.view.fittingSize
    var frame = NSRect(
      x: top.x - size.width / 2, y: top.y - size.height, width: size.width, height: size.height)
    if let room = screen?.visibleFrame {
      frame.origin.x = min(max(frame.minX, room.minX), room.maxX - frame.width)
    }
    panel.setFrame(frame, display: true)
    #if DEBUG
      if Self.isUnseen { (panel.alphaValue, panel.ignoresMouseEvents) = (0, true) }
    #endif
    self.panel = panel
    self.top = frame.maxY
    panel.delegate = self
    panel.makeKeyAndOrderFront(nil)
  }

  private var top: CGFloat = 0

  /// Nothing of what stood in it stays behind.
  func close() {
    guard let panel else { return }
    self.panel = nil
    panel.delegate = nil
    panel.orderOut(nil)
    panel.contentViewController = nil
    panel.close()
  }

  /// It grows downwards, away from the menu bar.
  func windowDidResize(_ notification: Notification) {
    guard let panel, panel.frame.maxY != top else { return }
    panel.setFrameOrigin(NSPoint(x: panel.frame.minX, y: top - panel.frame.height))
  }

  func windowDidResignKey(_ notification: Notification) {
    // A sheet or the file panel of the system belongs to it.
    guard panel?.attachedSheet == nil, panel?.childWindows?.isEmpty != false else { return }
    onResign()
  }
}
