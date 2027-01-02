import AppKit
import Look
import Observation
import SwiftUI
import XinuCards
import XinuFeatures
import XinuProtocol
import XinuSync

/// One window per kept id. AppKit must never save the page, its title or anything typed in it.
@MainActor
final class KeptWindows: NSObject, NSWindowDelegate {
  static let key = "keptWindows"
  private let defaults: UserDefaults?
  private let makeWindow: @MainActor (CGRect, NSWindow.StyleMask) -> NSWindow
  private var showMain: (@MainActor () -> Void)?
  private var client: Client?
  private var desk: Desk?
  private var workspace: Workspace?
  private var watching: Task<Void, Never>?
  private var reading: Task<Void, Never>?
  private var listed: [ViewId: KeptView] = [:]
  private(set) var windows: [ViewId: NSWindow] = [:]
  private var device: DeviceId?
  private var frames: [ViewId: String] = [:]

  init(
    defaults: UserDefaults? = .standard,
    makeWindow: @escaping @MainActor (CGRect, NSWindow.StyleMask) -> NSWindow = {
      NSWindow(contentRect: $0, styleMask: $1, backing: .buffered, defer: false)
    }
  ) {
    self.defaults = defaults
    self.makeWindow = makeWindow
    super.init()
  }

  /// Continue listening when the owner closes the main window.
  func start(client: Client, desk: Desk, showMain: @escaping @MainActor () -> Void) {
    guard self.client !== client else { return }
    stop()
    self.showMain = showMain
    self.client = client
    self.desk = desk
    watching = Task { [weak self] in
      for await (session, signing) in Observations({ (WindowSession(client), desk.isSigning) }) {
        guard !Task.isCancelled else { return }
        self?.changed(session, signing: signing)
      }
    }
  }

  func stop() {
    watching?.cancel()
    watching = nil
    suspend()
    client = nil
    desk = nil
    showMain = nil
    device = nil
    frames = [:]
  }

  isolated deinit { stop() }

  private func changed(_ session: WindowSession, signing: Bool) {
    if case .open(let current) = session, current === workspace {
      if signing {
        if !windows.isEmpty { showMain?() }
      } else {
        // A list that arrived during a signature had to wait to restore its windows.
        for id in frames.keys.sorted() where windows[id] == nil { restore(id) }
      }
      return
    }
    suspend()
    switch session {
    case .rest: break
    case .forget:
      device = nil
      frames = [:]
      defaults?.removeObject(forKey: Self.key)
    case .open(let workspace):
      self.workspace = workspace
      if device != workspace.deviceId {
        device = workspace.deviceId
        let saved = defaults?.dictionary(forKey: Self.key)
        if workspace.keepsData, saved?["device"] as? String == device {
          frames = saved?["frames"] as? [String: String] ?? [:]
        } else {
          frames = [:]
          defaults?.removeObject(forKey: Self.key)
        }
      }
      reading = Task { [weak self] in
        for await views in workspace.keptViews() {
          guard !Task.isCancelled, self?.workspace === workspace else { return }
          self?.update(views)
        }
      }
    }
  }

  /// Forget the live objects, but leave the layout for the next unlock.
  private func suspend() {
    reading?.cancel()
    reading = nil
    workspace = nil
    update(nil)
  }

  private func update(_ views: [KeptView]?) {
    let before = listed
    listed = Dictionary(
      (views ?? []).filter { $0.removedAt == nil }.map { ($0.id, $0) },
      uniquingKeysWith: { first, _ in first })
    for (id, window) in windows where listed[id] == nil {
      window.delegate = nil
      window.contentView = nil
      desk?.leftFront(kept: id)
      window.close()
      windows[id] = nil
    }
    // A missing list (lock, snapshot or first read) is not an empty list.
    guard views != nil, let client, let desk, let workspace, let showMain,
      case .open(let current) = client.phase, current === workspace
    else { return }
    let remaining = frames.filter { listed[$0.key] != nil }
    if remaining != frames {
      frames = remaining
      save()
    }
    for id in frames.keys.sorted() {
      guard let view = listed[id] else { continue }
      if let window = windows[id] {
        if before[id] != view, let page = window.contentView as? NSHostingView<KeptWindowContent> {
          page.rootView = KeptWindowContent(
            view, client: client, workspace: workspace, desk: desk, showMain: showMain)
        }
      } else {
        restore(id)
      }
    }
  }

  func canOpen(_ id: ViewId) -> Bool {
    guard let client, case .open(let current) = client.phase, current === workspace,
      !client.isCovered, client.offering == nil, client.pairing == nil, desk?.isSigning == false
    else { return false }
    return listed[id] != nil
  }

  func open(_ id: ViewId) {
    guard let window = window(for: id) else { return }
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
  }

  private func restore(_ id: ViewId) {
    window(for: id)?.orderBack(nil)
  }

  private func window(for id: ViewId) -> NSWindow? {
    guard canOpen(id), let view = listed[id], let client, let workspace, let desk, let showMain
    else { return nil }
    if let existing = windows[id] { return existing }
    let window = makeWindow(
      CGRect(origin: .zero, size: Size.Mac.keptWindow),
      [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView])
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.title = XinuMacApp.title
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.titlebarSeparatorStyle = .none
    window.toolbar = NSToolbar(identifier: "kept")
    window.toolbarStyle = .unified
    let page = NSHostingView(
      rootView: KeptWindowContent(
        view, client: client, workspace: workspace, desk: desk, showMain: showMain))
    page.sizingOptions = []
    window.contentView = page
    window.contentMinSize = Size.Mac.smallestKeptWindow
    if let frame = frames[id] {
      window.setFrame(from: frame)
    } else {
      window.center()
    }
    windows[id] = window
    window.delegate = self
    remember(window)
    return window
  }

  /// The keys of a talk have nothing to do there.
  func windowDidBecomeKey(_ notification: Notification) {
    if let id = view(of: notification) { desk?.cameToFront(kept: id) }
  }
  func windowDidResignKey(_ notification: Notification) {
    if let id = view(of: notification) { desk?.leftFront(kept: id) }
  }

  private func view(of notification: Notification) -> ViewId? {
    let window = notification.object as? NSWindow
    return windows.first { $0.value === window }?.key
  }

  func windowWillClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow,
      let id = windows.first(where: { $0.value === window })?.key
    else { return }
    window.contentView = nil
    desk?.leftFront(kept: id)
    windows[id] = nil
    frames[id] = nil
    save()
  }

  func windowDidMove(_ notification: Notification) { remember(notification.object as? NSWindow) }
  func windowDidResize(_ notification: Notification) { remember(notification.object as? NSWindow) }

  private func remember(_ window: NSWindow?) {
    guard let window, let id = windows.first(where: { $0.value === window })?.key else { return }
    frames[id] = window.frameDescriptor
    save()
  }

  private func save() {
    guard let device, workspace?.keepsData == true else { return }
    if frames.isEmpty {
      defaults?.removeObject(forKey: Self.key)
    } else {
      defaults?.set(["device": device, "frames": frames] as [String: Any], forKey: Self.key)
    }
  }
}
