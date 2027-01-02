import AppKit
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuProtocol

@testable import XinuFeatures
@testable import XinuMac

/// What the app shows outside its main window, for whoever looks at it: each state light and dark, with letters of the
/// usual size and of the largest. They have no reference: they lie in `XINU_PICTURES` with the pages of the whole window
/// (`mac-screens.ts`). Without that folder nothing is drawn, for the panels are seen on the screen meanwhile.
extension WindowTests {
  private nonisolated static let folder = ProcessInfo.processInfo.environment["XINU_PICTURES"]
    .flatMap {
      $0.isEmpty ? nil : URL(filePath: $0).appending(path: "screen/XinuMac")
    }

  private func shoot(
    _ name: String, _ app: TestWindow, at place: SourceLocation = #_sourceLocation,
    _ window: () -> NSWindow?
  ) async throws {
    let folder = try #require(Self.folder)
    let page = folder.appending(path: name)
    try FileManager.default.createDirectory(at: page, withIntermediateDirectories: true)
    defer { TextSize.shared.show(1) }
    for (size, letters) in [(CGFloat(1), "usual"), (2, "largest")] {
      TextSize.shared.show(size)
      for (look, light) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
        let shown = try #require(window(), "\(name) is not there", sourceLocation: place)
        shown.appearance = NSAppearance(named: look)
        shown.contentView?.layoutSubtreeIfNeeded()
        try await app.settle(.milliseconds(700))
        let image = try await picture(
          of: shown, isLight: look == .aqua, "\(name), \(letters), \(light)", app, at: place)
        let data = try #require(
          NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: page.appending(path: "mac-\(letters)-\(light).png"))
      }
    }
  }

  /// On a busy Mac the picture that the system has of a window is behind the app. Of a new window there is none yet, and
  /// one that just changed still has the look before. Each picture has the other look than the one before it, so the
  /// right look says that the picture is of now.
  private func picture(
    of shown: NSWindow, isLight: Bool, _ name: String, _ app: TestWindow, at place: SourceLocation
  ) async throws -> CGImage {
    let end = ContinuousClock.now + .seconds(10)
    var image = WindowPicture.image(of: shown)
    while try image.map(Self.isLight) != isLight, ContinuousClock.now < end {
      shown.displayIfNeeded()
      try await app.settle(.milliseconds(250))
      image = WindowPicture.image(of: shown)
    }
    let window = "window \(shown.windowNumber), visible: \(shown.isVisible), \(shown.frame)"
    let taken = try #require(image, "no picture of \(name): \(window)", sourceLocation: place)
    let isOfNow = try Self.isLight(taken) == isLight
    try #require(isOfNow, "\(name) still has the look before: \(window)", sourceLocation: place)
    return taken
  }

  /// On average a light page is nearly white and a dark one nearly black, whatever stands on it.
  private nonisolated static func isLight(_ image: CGImage) throws -> Bool {
    let side = 8
    var dots = [UInt8](repeating: 0, count: side * side)
    try dots.withUnsafeMutableBytes { bytes in
      let context = try #require(
        CGContext(
          data: bytes.baseAddress, width: side, height: side, bitsPerComponent: 8,
          bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(),
          bitmapInfo: CGImageAlphaInfo.none.rawValue))
      context.interpolationQuality = .high
      context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
    }
    return dots.reduce(0) { $0 + Int($1) } > dots.count * 128
  }

  /// A view of the app in a plain window, at the place where a person would see it.
  private func plain(_ content: some View) -> NSWindow {
    let host = NSHostingController(rootView: content)
    host.sizingOptions = .preferredContentSize
    let window = NSWindow(contentViewController: host)
    window.isReleasedWhenClosed = false
    window.styleMask = [.titled, .closable]
    window.orderBack(nil)
    return window
  }

  @Test(
    .enabled(
      if: WindowTests.folder != nil,
      "only to look at; runs on GitHub's Mac"))
  func picturesOfTheMenu() async throws {
    defer { FloatingPanel.isUnseen = true }
    for (scene, name) in [("quiet", "menu-nothing"), ("mac.work", "menu-several")] {
      let app = try await TestWindow(scene)
      let presence = try await presence(app, isUnseen: false)
      defer { presence.stop() }
      presence.menuBar.show()
      try await shoot(name, app) { presence.menuBar.panel.window }
      guard scene == "mac.work" else {
        #expect(presence.around.needsCount == 0)
        continue
      }
      #expect(presence.around.needsCount > 1)
      presence.menuBar.close()
      presence.lastWindowClosed()
      try await shoot("menu-login", app) { presence.menuBar.panel.window }
      app.session.send(.locked)
      try await app.wait("locked") { presence.around.open == nil }
      presence.menuBar.show()
      try await shoot("menu-locked", app) { presence.menuBar.panel.window }
    }
  }

  @Test(
    .enabled(
      if: WindowTests.folder != nil,
      "only to look at; runs on GitHub's Mac"))
  func picturesOfTheMenuWithoutTheMac() async throws {
    defer { FloatingPanel.isUnseen = true }
    for (scene, name) in [("quiet", "menu-away"), ("mac.work", "menu-away-several")] {
      let app = try await TestWindow(scene)
      let presence = try await presence(app, isUnseen: false)
      defer { presence.stop() }
      let workspace = try #require(presence.around.open?.workspace)
      await app.demo.daemon.turn {
        $0.unreachable = .hostSilent
        $0.cut()
      }
      try await app.wait("the Mac is away") { !workspace.link.isLive }
      presence.menuBar.show()
      try await shoot(name, app) { presence.menuBar.panel.window }
    }
  }

  @Test(
    .enabled(
      if: WindowTests.folder != nil,
      "only to look at; runs on GitHub's Mac"))
  func picturesOfTheQuickQuestion() async throws {
    defer { FloatingPanel.isUnseen = true }
    let app = try await TestWindow()
    let presence = try await presence(app, isUnseen: false)
    defer { presence.stop() }
    let panel = presence.quick
    await panel.open()
    let quick = try #require(presence.around.open?.quick)
    try await shoot("quick-empty", app) { panel.panel.window }

    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: file, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: file) }
    let offer = file.appending(path: "Heat pump offer.txt")
    try Data("Installation in week 6, two days.".utf8).write(to: offer)
    await panel.open(
      with: .words("Installation takes two days and needs a free wall of at least three metres."))
    await panel.open(with: .files(at: [offer]))
    try await app.wait("the file is there") { quick.composer?.attachments.isEmpty == false }
    try await shoot("quick-quoted", app) { panel.panel.window }

    // Return without a space asks for it.
    #expect(await quick.send() == nil)
    #expect(quick.choosing == .space)
    try await shoot("quick-choosing", app) { panel.panel.window }

    // It was not sent, and another app brings the next one. Both stay.
    quick.choose(space: "personal")
    panel.close()
    await panel.open(with: .words("Is this the same model?"))
    #expect(quick.waiting == 1)
    try await shoot("quick-unsent", app) { panel.panel.window }

    // The Mac takes no new talk now.
    await app.demo.daemon.turn {
      $0.refusals["/threads"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    quick.choose(space: "personal")
    #expect(await quick.send() == nil)
    #expect(quick.composer?.problem != nil)
    try await shoot("quick-refused", app) { panel.panel.window }

    await app.demo.daemon.turn { $0.refusals["/threads"] = nil }
    #expect(await quick.send() != nil)
    try await app.wait("the answer is there") {
      quick.answer.map { !$0.items.isEmpty && !$0.isRunning } == true
    }
    try await shoot("quick-answer", app) { panel.panel.window }
  }

  @Test(
    .enabled(
      if: WindowTests.folder != nil,
      "only to look at; runs on GitHub's Mac"))
  func picturesOfTheKeysAndTheOptions() async throws {
    let app = try await TestWindow()
    let keys = plain(
      KeySheet(desk: app.desk, options: MacOptions(defaults: nil, login: .none), isOpen: true))
    defer { keys.close() }
    try await shoot("keys", app) { keys }
    let options = plain(
      MacOptionsCard(options: MacOptions(defaults: nil, login: .none))
        .frame(width: Size.macCard).padding(Space.xl).background(Tint.canvas).tint(Tint.ink))
    defer { options.close() }
    try await shoot("options", app) { options }
  }

  @Test(
    .enabled(
      if: WindowTests.folder != nil,
      "only to look at; runs on GitHub's Mac"))
  func picturesOfWindowsOfTheirOwn() async throws {
    let app = try await TestWindow()
    let presence = try await presence(app)
    defer { presence.stop() }
    let own = OwnWindows(around: presence.around, defaults: nil) {}
    own.turn(to: WindowSession(app.demo.client))
    defer { own.closeAll() }
    app.desk.open("mara")
    let talk = try #require(app.desk.ownWindow)
    for (one, name) in [(talk, "own-talk"), (OwnWindow.inbox, "own-needs-you")] {
      own.open(one)
      try await shoot(name, app) { own.windows[one] }
    }
  }
}
