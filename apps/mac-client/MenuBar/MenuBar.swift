import AppKit
import Observation
import SwiftUI
import XinuFeatures

/// The item in the menu bar and the panel under it. Behind the lock the item shows its mark and a number.
@MainActor
final class MenuBar: NSObject {
  private let around: MacAround
  private let acts: (MenuBar) -> MenuActs
  private var item: NSStatusItem?
  private var watching: Task<Void, Never>?
  private(set) lazy var panel = FloatingPanel { [weak self] in self?.close() }

  init(around: MacAround, acts: @escaping (MenuBar) -> MenuActs) {
    (self.around, self.acts) = (around, acts)
    super.init()
  }

  /// The number comes from the store, and only when it changes.
  func start() {
    guard watching == nil else { return }
    let around = around
    watching = Task { [weak self] in
      let states = Observations({
        (around.options.showsItem, around.needsCount, EarSign.shared.first)
      })
      for await (shows, count, ear) in states {
        guard !Task.isCancelled else { return }
        // Whoever hides the item still sees that somebody listens.
        self?.draw(shows: shows || ear != nil, count: count, ear: ear)
      }
    }
  }

  func stop() {
    watching?.cancel()
    watching = nil
    close()
    draw(shows: false, count: 0)
  }

  var button: NSStatusBarButton? { item?.button }

  private func draw(shows: Bool, count: Int, ear: EarSign.Ear? = nil) {
    guard shows else {
      if let item { NSStatusBar.system.removeStatusItem(item) }
      item = nil
      return
    }
    let item = item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    self.item = item
    guard let button = item.button else { return }
    button.image = NSImage(systemSymbolName: Self.symbol(ear), accessibilityDescription: nil)
    button.imagePosition = .imageLeading
    button.title = Self.number(count)
    button.setAccessibilityLabel(
      [Self.label(count), ear.map { Self.words($0) }].compactMap(\.self).joined(separator: ", "))
    button.toolTip = ear.map { Self.words($0) }
    button.target = self
    button.action = #selector(clicked)
  }

  static func symbol(_ ear: EarSign.Ear?) -> String {
    switch ear {
    case nil: "bubble.left.fill"
    case .live: "waveform"
    case .meeting: "record.circle"
    case .called: "ear.badge.waveform"
    case .wake: "ear"
    }
  }
  static func words(_ ear: EarSign.Ear) -> String {
    switch ear {
    case .live: String(localized: "A live talk is on")
    case .meeting: String(localized: "Taking notes of a meeting")
    case .called: String(localized: "A bot was called")
    case .wake: String(localized: "Listening for a name")
    }
  }

  static func number(_ count: Int) -> String { count == 0 ? "" : " \(count)" }
  static func label(_ count: Int) -> String {
    switch count {
    case 0: String(localized: "Xinu Bot")
    case 1: String(localized: "Xinu Bot, 1 thing needs you")
    default: String(localized: "Xinu Bot, \(count) things need you")
    }
  }

  @objc private func clicked() {
    // The item takes no keyboard, so the panel is still there at the second click.
    if panel.isShown { return close() }
    Task { await open() }
  }

  /// A locked app asks the owner first. When they say no, or there is no pairing, the panel has the ways in and no word
  /// of a bot.
  func open() async {
    _ = await around.unlock()
    show()
  }

  func show() {
    let screen = button?.window?.screen ?? NSScreen.main
    let place = button.flatMap { button in
      button.window?.convertToScreen(button.convert(button.bounds, to: nil))
    }
    let room = screen?.visibleFrame ?? .zero
    let top = place.map { NSPoint(x: $0.midX, y: $0.minY) } ?? NSPoint(x: room.maxX, y: room.maxY)
    panel.show(
      MenuPanel(around: around, acts: acts(self)), named: XinuMacApp.title, top: top, on: screen)
  }

  func close() { panel.close() }
}
