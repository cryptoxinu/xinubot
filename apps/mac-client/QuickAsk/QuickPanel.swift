import AppKit
import SwiftUI
import XinuFeatures
import XinuProtocol

/// The quick question over whatever app the owner is in.
@MainActor
final class QuickPanel {
  private let around: MacAround
  private let showMain: @MainActor () -> Void
  private let said: @MainActor (String) -> Void
  /// It stays when the owner goes to another app, so that a file from there can be dropped on it. Escape and the keys put
  /// it away.
  let panel = FloatingPanel()

  init(
    around: MacAround, showMain: @escaping @MainActor () -> Void,
    said: @escaping @MainActor (String) -> Void
  ) {
    (self.around, self.showMain, self.said) = (around, showMain, said)
  }

  /// The keys open it and put it away.
  func toggle() { if panel.hasKeyboard { close() } else { Task { await open() } } }

  /// A locked app asks the owner first. What another app handed over waits in memory until they said yes. Without a
  /// pairing the window comes, which has the way to one.
  func open(with arrival: QuickArrival? = nil) async {
    guard await around.ask(with: arrival), let quick = around.open?.quick else {
      if around.isUnpaired { showMain() }
      return
    }
    quick.write()
    guard !panel.isShown else { return panel.takeKeyboard() }
    let screen = NSScreen.main
    let room = screen?.visibleFrame ?? .zero
    let view = QuickAskView(quick, showMain: showMain) { [weak self] in
      self?.show($0)
    } hide: { [weak self] in
      self?.close()
    }
    .environment(\.saidHere, said)
    panel.show(
      view, named: String(localized: "Quick question"),
      top: NSPoint(x: room.midX, y: room.maxY - room.height / 5), on: screen)
  }

  private func show(_ talk: ThreadId) {
    around.client.destination = .thread(talk)
    showMain()
  }

  func close() { panel.close() }
}
