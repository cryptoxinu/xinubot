import Look
import SwiftUI
import XinuCompat
import XinuFeatures

/// The menus. Every main act of the window can be reached from here and has its key.
struct MacCommands: Commands {
  let desk: Desk
  @FocusedValue(\.toggleBotComputer) private var toggleComputer
  @FocusedValue(\.openCurrentView) private var openView

  var body: some Commands {
    CommandGroup(replacing: .appSettings) {
      Button("Settings…") { desk.goToSettings() }.keyboardShortcut(",").disabled(isBusy)
    }
    CommandGroup(replacing: .newItem) {
      Button("New Talk") { desk.newTalk() }.keyboardShortcut("n").disabled(!isInTalk)
      Button("Open in New Window") { openView?() }
        .keyboardShortcut("n", modifiers: [.command, .option]).disabled(isBusy || openView == nil)
      // It is there without any bot too.
      Button("New Bot…") { desk.go(to: .newBot) }
        .keyboardShortcut("n", modifiers: [.command, .shift]).disabled(!desk.isReady)
      if desk.hasRooms { Button("Add a Device…") { desk.addDevice() }.disabled(isBusy) }
      Button("Find a Bot") { desk.search() }.keyboardShortcut("k").disabled(isBusy)
    }
    CommandGroup(replacing: .sidebar) {
      let size = TextSize.shared
      Button("Bigger") { size.grow() }.keyboardShortcut("+").disabled(!size.canGrow)
      Button("Smaller") { size.shrink() }.keyboardShortcut("-").disabled(!size.canShrink)
      Button("Usual Size") { size.reset() }.keyboardShortcut("0").disabled(size.isUsual)
      Divider()
      Button("Show or Hide Sidebar") { desk.toggleSidebar() }
        .keyboardShortcut("s", modifiers: [.command, .control])
      if desk.hasScreen(Desk.computer) {
        let isOpen = desk.panel?.surface == Desk.computer
        Button("Computer") {
          if isOpen { desk.closePanel() } else { toggleComputer?() }
        }
        .keyboardShortcut("i", modifiers: [.command, .option])
        .disabled(!isInTalk || (!isOpen && toggleComputer == nil))
      }
      Button("Close Panel") { desk.closePanel() }
        .keyboardShortcut("w", modifiers: [.command, .option]).disabled(isBusy || desk.isPlain)
      Divider()
    }
    CommandMenu("Go") {
      Button("Needs You") { desk.go(.inbox) }.keyboardShortcut("j").disabled(isBusy)
      if desk.hasRooms {
        Button("Rooms") { desk.go(to: .rooms) }.keyboardShortcut("r").disabled(isBusy)
      }
      Button("Write") { desk.write() }.keyboardShortcut("l").disabled(!isInTalk)
      Divider()
      Button("Next Bot") { desk.step(1) }
        .keyboardShortcut(.downArrow, modifiers: [.command, .option]).disabled(isBusy)
      Button("Previous Bot") { desk.step(-1) }
        .keyboardShortcut(.upArrow, modifiers: [.command, .option]).disabled(isBusy)
      Divider()
      ForEach(Array(desk.stops.prefix(9).enumerated()), id: \.element.id) { index, stop in
        Button(stop.name) { desk.open(stop.id) }
          .keyboardShortcut(KeyEquivalent(Character("\(index + 1)"))).disabled(isBusy)
      }
    }
  }

  /// Nothing goes on behind a decision to sign.
  private var isBusy: Bool { !desk.isReady || desk.spot == nil }

  private var isInTalk: Bool {
    guard desk.isReady, case .thread? = desk.spot else { return false }
    return true
  }
}
