import Look
import SwiftUI
import XinuCompat
import XinuFeatures
import XinuSync

/// The menus, from the table that the list of keys is made of too. What cannot be done now is pale and says why.
struct MacCommands: Commands {
  let desk: Desk
  let own: OwnWindows
  let meetings: MeetingDesk?
  @Environment(\.openWindow) private var openWindow
  @FocusedValue(\.toggleBotComputer) private var toggleComputer
  @FocusedValue(\.openCurrentView) private var openView

  var body: some Commands {
    CommandGroup(replacing: .appSettings) {
      item(.settings)
      if DayServices.enabled {
        Button("Today…") { openWindow(id: "today-connections") }.disabled(!desk.isReady)
      }
    }
    CommandGroup(replacing: .newItem) { items(.file) }
    CommandGroup(after: .textEditing) { items(.edit) }
    CommandGroup(replacing: .sidebar) {
      items(.view)
      Divider()
    }
    CommandMenu("Go") {
      items(.go)
      Divider()
      ForEach(Array(desk.stops.prefix(MacCommand.mostBots).enumerated()), id: \.element.id) {
        index, stop in
        Button(stop.name) {
          showMain()
          desk.open(stop.id)
        }
        .keyboardShortcut(MacCommand.bot(index).shortcut).disabled(!desk.isReady)
      }
    }
    CommandGroup(replacing: .help) {
      Button(KeySheet.title) { openWindow(id: KeySheet.window) }
    }
  }

  private func items(_ menu: MacCommand.Menu) -> some View {
    ForEach(menu.commands) { item($0) }
  }

  private func item(_ command: MacCommand) -> some View {
    let reason = reason(against: command)
    return Button {
      act(command)
    } label: {
      if command == .unread, desk.unreadOnly {
        Label {
          Text(command.title)
        } icon: {
          Image(systemName: "checkmark")
        }
      } else {
        Text(command.title)
      }
    }
    .keyboardShortcut(command.key?.shortcut)
    .disabled(reason != nil)
    .help(reason.map { Text($0) } ?? Text(verbatim: ""))
  }

  /// Three things that only the window or the system knows. All else is in the table of the desk.
  private func reason(against command: MacCommand) -> LocalizedStringResource? {
    let size = TextSize.shared
    switch command {
    // What listens can always be ended, also behind the lock.
    case .meeting where meetings?.now != nil: return nil
    case .meeting where meetings == nil: return "This is only a demo"
    case .bigger where !size.canGrow: return "The letters are at their largest"
    case .smaller where !size.canShrink: return "The letters are at their smallest"
    case .usualSize where size.isUsual: return "The letters have this size"
    case .newWindow where openView != nil && desk.isReady: return nil
    case .computer where desk.reason(against: command) == nil:
      return isComputerOpen || toggleComputer != nil ? nil : "This bot has no computer now"
    default: return desk.reason(against: command)
    }
  }

  private var isComputerOpen: Bool { desk.panel?.surface == Desk.computer }

  private func showMain() { openWindow(id: "main") }

  private func act(_ command: MacCommand) {
    let size = TextSize.shared
    switch command {
    case .bigger: return size.grow()
    case .smaller: return size.shrink()
    case .usualSize: return size.reset()
    case .newWindow:
      if let openView { openView() } else if let one = desk.ownWindow { own.open(one) }
      return
    // It may be the menu of an app without a window, and a meeting needs none.
    case .meeting: return startOrEndMeeting()
    case .find, .findNext: if !desk.isOwnInFront { showMain() }
    case .stop: if !desk.hasOtherInFront { showMain() }
    default: showMain()
    }
    switch command {
    case .settings: desk.goToSettings()
    case .newTalk: desk.newTalk()
    case .newBot: desk.go(to: .newBot)
    case .addDevice: desk.addDevice()
    case .goTo: desk.search()
    case .find: desk.findInTalk()
    case .findNext: desk.findNext()
    case .stop: desk.stopRun()
    case .notNow: desk.askToPutOff()
    case .pause: desk.askToPause()
    case .unread: desk.toggleUnread()
    case .sidebar: desk.toggleSidebar()
    case .computer: if isComputerOpen { desk.closePanel() } else { toggleComputer?() }
    case .closePanel: desk.closePanel()
    case .pinBot: desk.pinOpenBot()
    case .botUp: desk.moveOpenBot(-1)
    case .botDown: desk.moveOpenBot(1)
    case .inbox: desk.go(.inbox)
    case .rooms: desk.go(to: .rooms)
    case .write: desk.write()
    case .talk: TalkCommand.shared.startOrStop()
    case .liveTalk: TalkCommand.shared.startOrStopLive()
    case .nextBot: desk.step(1)
    case .previousBot: desk.step(-1)
    case .bigger, .smaller, .usualSize, .newWindow, .meeting: break
    }
  }

  /// In an open talk they are the notes of that talk, so what was said there about them holds.
  private func startOrEndMeeting() { meetings?.startOrEnd(in: desk.openTalk) }
}
