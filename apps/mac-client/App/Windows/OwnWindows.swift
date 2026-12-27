import AppKit
import Look
import SwiftUI
import XinuFeatures
import XinuSync

/// A talk or "Needs you" in a window of its own, one for each. What is written down of them is an id and a place.
@MainActor
final class OwnWindows: NSObject, NSWindowDelegate {
  static let key = "ownWindows"
  private let defaults: UserDefaults?
  private let around: MacAround
  private let showMain: @MainActor () -> Void
  private let makeWindow: @MainActor (CGRect, NSWindow.StyleMask) -> NSWindow
  private(set) var windows: [OwnWindow: NSWindow] = [:]
  private var frames: [String: String] = [:]
  private var device: String?

  init(
    around: MacAround, defaults: UserDefaults? = .standard,
    makeWindow: @escaping @MainActor (CGRect, NSWindow.StyleMask) -> NSWindow = {
      NSWindow(contentRect: $0, styleMask: $1, backing: .buffered, defer: false)
    }, showMain: @escaping @MainActor () -> Void
  ) {
    (self.around, self.defaults, self.showMain) = (around, defaults, showMain)
    self.makeWindow = makeWindow
    super.init()
  }

  /// After the app opened, closed itself or lost its pairing.
  func turn(to session: WindowSession) {
    switch session {
    case .open(let workspace):
      guard device != workspace.deviceId || windows.isEmpty else { return }
      if device != workspace.deviceId {
        device = workspace.deviceId
        let saved = defaults?.dictionary(forKey: Self.key)
        let isOurs = workspace.keepsData && saved?["device"] as? String == device
        frames = isOurs ? saved?["frames"] as? [String: String] ?? [:] : [:]
        if !isOurs { defaults?.removeObject(forKey: Self.key) }
      }
      for id in frames.keys.sorted() {
        if let one = OwnWindow(id: id) { window(for: one)?.orderBack(nil) }
      }
    case .rest: closeAll()
    case .forget:
      closeAll()
      (device, frames) = (nil, [:])
      defaults?.removeObject(forKey: Self.key)
    }
  }

  /// The layout stays for the next unlock.
  func closeAll() {
    for (one, window) in windows {
      around.desk.closed(one)
      window.delegate = nil
      window.contentView = nil
      window.close()
    }
    windows = [:]
  }

  func open(_ one: OwnWindow) {
    guard let window = window(for: one) else { return }
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
  }

  private func window(for one: OwnWindow) -> NSWindow? {
    if let known = windows[one] { return known }
    guard let open = around.open, open.isThere(one), !around.desk.isSigning else { return nil }
    let window = makeWindow(
      CGRect(origin: .zero, size: Size.Mac.ownWindow),
      [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView])
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    // The system lists the title in menus and in Mission Control, so it names no talk.
    window.title = XinuMacApp.title
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.toolbar = NSToolbar(identifier: "own")
    window.toolbarStyle = .unified
    let page = NSHostingView(
      rootView: OwnWindowContent(one, around: around, showMain: showMain) { [weak self] in
        self?.windows[one]?.close()
      }.ignoresSafeArea())
    page.sizingOptions = []
    window.contentView = page
    window.contentMinSize = Size.Mac.smallestOwnWindow
    if let frame = frames[one.id] { window.setFrame(from: frame) } else { window.center() }
    windows[one] = window
    window.delegate = self
    remember(window)
    return window
  }

  func windowWillClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow,
      let one = windows.first(where: { $0.value === window })?.key
    else { return }
    window.contentView = nil
    around.desk.closed(one)
    windows[one] = nil
    frames[one.id] = nil
    save()
  }

  /// "Find in Talk" goes to the window that has the keyboard.
  func windowDidBecomeKey(_ notification: Notification) {
    if let one = window(of: notification) { around.desk.cameToFront(one) }
  }
  func windowDidResignKey(_ notification: Notification) {
    if let one = window(of: notification) { around.desk.leftFront(one) }
  }

  private func window(of notification: Notification) -> OwnWindow? {
    let window = notification.object as? NSWindow
    return windows.first { $0.value === window }?.key
  }

  func windowDidMove(_ notification: Notification) { remember(notification.object as? NSWindow) }
  func windowDidResize(_ notification: Notification) { remember(notification.object as? NSWindow) }

  private func remember(_ window: NSWindow?) {
    guard let window, let one = windows.first(where: { $0.value === window })?.key else { return }
    frames[one.id] = window.frameDescriptor
    save()
  }

  private func save() {
    guard let device, around.open?.workspace.keepsData == true else { return }
    if frames.isEmpty {
      defaults?.removeObject(forKey: Self.key)
    } else {
      defaults?.set(["device": device, "frames": frames] as [String: Any], forKey: Self.key)
    }
  }
}
