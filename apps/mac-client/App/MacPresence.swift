import AppKit
import Observation
import SwiftUI
import XinuFeatures
import XinuSync

/// Everything of the app that goes on without its main window.
@MainActor
final class MacPresence {
  let around: MacAround
  let meetings: MeetingDesk?
  let wake: WakeDesk?
  let kept = KeptWindows()
  private let keepsWindows: Bool
  private(set) lazy var own: OwnWindows = OwnWindows(
    around: around, defaults: keepsWindows ? .standard : nil
  ) { [weak self] in
    self?.showMain()
  }
  private(set) lazy var menuBar: MenuBar = MenuBar(around: around) { [weak self] _ in
    MenuActs(
      showMain: { self?.showMain() }, ask: { self?.quick.toggle() }, quit: { NSApp.terminate(nil) },
      close: { self?.menuBar.close() }, meetings: self?.meetings,
      wake: self?.wake)
  }
  private(set) lazy var quick: QuickPanel = QuickPanel(around: around) { [weak self] in
    self?.showMain()
  } said: { [weak self] in
    self?.said($0)
  }
  private lazy var hotKeys: HotKeys = HotKeys { [weak self] in self?.quick.toggle() }
  private let recorder = KeyRecorder()
  private lazy var service: AskService = AskService { [weak self] arrival in
    guard let self else { return }
    Task { await self.quick.open(with: arrival) }
  }
  private var following: Task<Void, Never>?
  private var naming: Task<Void, Never>?
  private var closing: (any NSObjectProtocol)?
  /// SwiftUI alone can bring the main window back. It says how when that window is there for the first time.
  private var openMain: (@MainActor () -> Void)?

  /// `keepsWindows`: which windows are open is written down for the next start.
  init(
    client: Client, desk: Desk, meetings: MeetingDesk? = nil, wake: WakeDesk? = nil,
    options: MacOptions, keepsWindows: Bool = true
  ) {
    self.keepsWindows = keepsWindows
    around = MacAround(client: client, desk: desk, options: options)
    (self.meetings, self.wake) = (meetings, wake)
  }

  /// `holdsKeys` is off in a test: the keys and the Services menu belong to the whole Mac.
  func start(holdsKeys: Bool = true) {
    guard following == nil else { return }
    let client = around.client
    following = Task { [weak self] in
      for await session in Observations({ WindowSession(client) }) {
        guard !Task.isCancelled else { return }
        self?.turn(to: session)
      }
    }
    closing = NotificationCenter.default.addObserver(
      forName: NSWindow.willCloseNotification, object: nil, queue: .main
    ) { [weak self] _ in
      // The window that closes is still there at this moment.
      Task { @MainActor [weak self] in self?.windowClosed() }
    }
    // Asked for in a talk or in the menu bar, and the reason why not stands on the page of the meetings.
    meetings?.onProblem = { [weak self] in
      self?.showMain()
      self?.around.desk.goToMeetings()
    }
    if let wake { listen(with: wake) }
    guard holdsKeys else { return }
    menuBar.start()
    around.options.holdKeys { [hotKeys] in hotKeys.hold($0) }
    recorder.start(around.options)
    NSApp.servicesProvider = service
  }

  /// It knows the bots as they are called now, and a call opens the window at the talk of the bot.
  private func listen(with wake: WakeDesk) {
    wake.onCall = { [weak self] call in
      guard let self else { return false }
      self.showMain()
      return await self.around.talk(with: call)
    }
    naming = Task { [around] in
      for await names in Observations({ around.names }) {
        guard !Task.isCancelled else { return }
        wake.know(names)
      }
    }
  }

  func stop() {
    following?.cancel()
    naming?.cancel()
    (following, naming) = (nil, nil)
    if let closing { NotificationCenter.default.removeObserver(closing) }
    closing = nil
    menuBar.stop()
    quick.close()
    own.closeAll()
    recorder.stop()
    hotKeys.stop()
  }

  /// A lock closes both panels before it takes away what they show.
  func turn(to session: WindowSession) {
    if case .open = session {
    } else {
      quick.close()
      menuBar.close()
    }
    around.turn(to: session)
    own.turn(to: session)
    // It came before the owner said yes, or it started the app.
    if around.open != nil, around.hasArrivals { Task { await quick.open() } }
  }

  // MARK: Addresses, and files on the Dock icon

  /// What an address leads to is in the main window, which may be closed. It only shows something.
  func take(urls: [URL]) {
    if let link = urls.compactMap({ AppLink($0) }).last {
      around.client.destination = link
      showMain()
    }
    take(files: urls.filter(\.isFileURL))
  }

  private var arriving: [URL] = []

  /// The system may tell the app and its window of the same files, and of each by itself. So they are gathered until
  /// all of this event is told, and then they stand in one quick question.
  func take(files: [URL]) {
    // A shared bot is looked at in the main window, and is no file for a question.
    if let link = files.compactMap({ AppLink.opening(file: $0) }).last {
      around.client.destination = link
      showMain()
    }
    let files = files.filter { AppLink.opening(file: $0) == nil }
    let isFirst = arriving.isEmpty
    for file in files where file.isFileURL && !arriving.contains(file) { arriving.append(file) }
    guard isFirst, !arriving.isEmpty else { return }
    Task {
      let files = arriving
      arriving = []
      await quick.open(with: .files(at: files))
    }
  }

  // MARK: The main window

  func mainWindow(opensWith open: @escaping @MainActor () -> Void) { openMain = open }

  func showMain() {
    NSApp.activate()
    openMain?()
  }

  private func windowClosed() {
    let isAnyLeft = NSApp.windows.contains {
      $0.styleMask.contains(.titled) && ($0.isVisible || $0.isMiniaturized)
    }
    guard !isAnyLeft else { return }
    lastWindowClosed()
  }

  func lastWindowClosed() { if around.options.lastWindowClosed() { menuBar.show() } }

  /// The owner said it here. Another device of theirs changes nothing on this Mac.
  func said(_ words: String) {
    guard around.options.heard(words) else { return }
    quick.close()
    menuBar.show()
  }
}
