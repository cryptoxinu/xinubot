import AppKit
import Observation
import SwiftUI
import XinuCards
import XinuFeatures
import XinuLink
import XinuPlatform
import XinuSync

/// The app goes on without its window, so that notices still come. A click in the Dock brings the window back.
@MainActor @Observable
final class MacDelegate: NSObject, NSApplicationDelegate {
  let client: Client
  /// Nil in a test and in a demo, which hear nothing of this Mac.
  let meetings: MacMeetings?
  let wake: MacWake?
  let files: MacFiles
  let journal: WorkJournal
  /// What the window shows. It is here because the menu bar and the quick question lead there without a window too.
  let window = Desk()
  /// Of the demo, which has a client of its own.
  private var shown: MacPresence?
  var presence: MacPresence { shown ?? standing }
  @ObservationIgnored private lazy var standing: MacPresence = MacPresence(
    client: client, desk: window, meetings: meetings?.desk, wake: wake?.desk,
    options: Self.isOnlyShown
      ? MacOptions(defaults: nil, login: .none) : MacOptions(defaults: .standard, login: .system))
  private let desk: NoticeDesk
  private let catalog = Catalog(registrations)
  @ObservationIgnored private let refresh = NSBackgroundActivityScheduler(
    identifier: "\(Bundle.main.bundleIdentifier ?? "").refresh")
  /// Around this, when the system finds a good moment.
  private static let refreshPause: TimeInterval = 60 * 60

  override init() {
    let keys = MacKeys.standard
    meetings = Self.isOnlyShown ? nil : MacMeetings(spool: keys.meetings)
    wake = Self.isOnlyShown ? nil : MacWake()
    files = MacFiles(vault: keys.mirror)
    journal = WorkJournal(vault: keys.mirror)
    client = Client(
      platform: .mac(keys: keys.vault, mirror: keys.mirror, meetings: meetings?.desk, files: files),
      identities: keys.identities,
      transport: AppWays.standard,
      offers: OfferWays(
        place: AppWays.offered, hasHost: { HostApp.isHere() },
        // Without the link this app could be let in and then never reach the host.
        hand: AppWays.hasLink
          ? HostDesk(Bundle.main.infoDictionary, beside: Bundle.main.bundlePath)?.hand : nil),
      locks: .mac, notices: .line)
    desk = NoticeDesk(client: client, catalog: catalog)
    super.init()
  }

  #if DEBUG
    func show(_ presence: MacPresence) { shown = presence }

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
    guard !Self.isOnlyShown else { return }
    desk.open()
    keepFresh()
    presence.start()
    meetings?.start()
    wake?.start()
    Task { [meetings, client] in await meetings?.desk.start(with: client) }
    journal.start(client)
    // Opened by the login, it waits in the menu bar.
    if Self.isOpenedByLogin, presence.around.options.showsItem { NSApp.hide(nil) }
  }

  /// Files on the Dock icon, and addresses of the app.
  func application(_ application: NSApplication, open urls: [URL]) {
    presence.take(urls: urls)
  }

  /// The system says so in the event that opens the app.
  private static var isOpenedByLogin: Bool {
    let event = NSAppleEventManager.shared().currentAppleEvent
    return event?.eventID == AEEventID(kAEOpenApplication)
      && event?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue
        == OSType(keyAELaunchedAsLogInItem)
  }

  /// What this Mac holds for the time without a network is read again now and then, also when nobody opens the app.
  private func keepFresh() {
    refresh.repeats = true
    refresh.interval = Self.refreshPause
    refresh.schedule { [client, catalog] finish in
      Task { @MainActor in
        await client.wake { await catalog.wake($0) }
        finish(.finished)
      }
    }
  }

  /// With the app go its notices and its number in the Dock: nothing would take them back any more.
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard !Self.isOnlyShown else { return .terminateNow }
    presence.stop()
    journal.close()
    Task {
      await wake?.stop()
      await meetings?.stop()
      await journal.flush()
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
      // The system would keep a picture of what it shows, and the words in its fields.
      window.isRestorable = false
      window.toolbarStyle = .unified
      window.titlebarSeparatorStyle = .none
      window.titlebarAppearsTransparent = true
      window.titleVisibility = .hidden
    }
  }
}
