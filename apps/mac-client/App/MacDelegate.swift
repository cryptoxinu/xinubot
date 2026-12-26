import AppKit
import SwiftUI
import XinuCards
import XinuFeatures
import XinuLink
import XinuPlatform
import XinuSync

/// The app goes on without its window, so that notices still come. A click in the Dock brings the window back.
@MainActor
final class MacDelegate: NSObject, NSApplicationDelegate {
  let client: Client
  private let desk: NoticeDesk

  override init() {
    let keys = MacKeys.standard
    // Until the store of the Mac is sealed (L35, rule 8) nothing of it is written to the disk, and each start reads
    // everything from the host again.
    client = Client(
      platform: .mac(keys: keys.vault, mirror: MemoryVault()), identities: keys.identities,
      transport: AppWays.standard,
      offers: OfferWays(
        place: AppWays.offered, hasHost: { HostApp.isHere() },
        // Without the link this app could be let in and then never reach the host.
        hand: AppWays.hasLink
          ? HostDesk(Bundle.main.infoDictionary, beside: Bundle.main.bundlePath)?.hand : nil))
    desk = NoticeDesk(client: client, catalog: Catalog(registrations))
    super.init()
  }

  #if DEBUG
    /// An app that only takes a picture of itself or runs tests has no place in the Dock and never comes to the front.
    func applicationWillFinishLaunching(_ notification: Notification) {
      guard Self.isTested || DemoStart.asked?.picture != nil else { return }
      NSApp.setActivationPolicy(.accessory)
      WindowPicture.alwaysInFront()
    }

    private static let isTested =
      ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    /// A test or a demo has a client of its own, and says nothing to the system.
    private static let isOnlyShown = isTested || DemoStart.asked != nil
  #else
    private static let isOnlyShown = false
  #endif

  func applicationDidFinishLaunching(_ notification: Notification) {
    if !Self.isOnlyShown { desk.open() }
  }

  /// With the app go its notices and its number in the Dock: nothing would take them back any more.
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard !Self.isOnlyShown else { return .terminateNow }
    Task {
      await client.quit()
      sender.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }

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
