import Foundation
import SwiftUI
import XinuCards
import XinuProtocol

/// A key of the Mac app with what is held beside it.
public struct MacKey: Hashable, Sendable {
  public let character: Character
  public let modifiers: EventModifiers

  init(_ character: Character, _ modifiers: EventModifiers = .command) {
    (self.character, self.modifiers) = (character, modifiers)
  }

  public var shortcut: KeyboardShortcut {
    KeyboardShortcut(KeyEquivalent(character), modifiers: modifiers)
  }

  public static func == (a: Self, b: Self) -> Bool {
    a.character == b.character && a.modifiers.rawValue == b.modifiers.rawValue
  }
  public func hash(into hasher: inout Hasher) {
    hasher.combine(character)
    hasher.combine(modifiers.rawValue)
  }

  /// As the menus of the system write it.
  public var words: String { Self.held(modifiers) + Self.name(character) }

  static func held(_ modifiers: EventModifiers) -> String {
    let all: [(EventModifiers, String)] = [
      (.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘"),
    ]
    return all.filter { modifiers.contains($0.0) }.map(\.1).joined()
  }

  private static func name(_ character: Character) -> String {
    switch character {
    case KeyEquivalent.upArrow.character: "↑"
    case KeyEquivalent.downArrow.character: "↓"
    default: character.uppercased()
    }
  }
}

/// Every act of the Mac app that stands in a menu. The menus and the list "Keyboard Shortcuts" are made of this table
/// and of nothing else, so that neither can name a key that the other does not have.
public enum MacCommand: String, CaseIterable, Identifiable, Sendable {
  case settings
  case newTalk, newWindow, newBot, addDevice, goTo
  case find, findNext, stop, notNow, pause
  case bigger, smaller, usualSize, unread, sidebar, computer, closePanel
  case pinBot, botUp, botDown
  case inbox, rooms, write, talk, liveTalk, meeting, nextBot, previousBot

  public enum Menu: CaseIterable, Sendable {
    case app, file, edit, view, go

    public var title: LocalizedStringResource {
      switch self {
      case .app: "Xinu Bot"
      case .file: "File"
      case .edit: "Edit"
      case .view: "View"
      case .go: "Go"
      }
    }
    public var commands: [MacCommand] { MacCommand.allCases.filter { $0.menu == self } }
  }

  public var id: String { rawValue }

  public var menu: Menu {
    switch self {
    case .settings: .app
    case .newTalk, .newWindow, .newBot, .addDevice, .goTo: .file
    case .find, .findNext, .stop, .notNow, .pause: .edit
    case .bigger, .smaller, .usualSize, .unread, .sidebar, .computer, .closePanel: .view
    case .pinBot, .botUp, .botDown: .view
    case .inbox, .rooms, .write, .talk, .liveTalk, .meeting, .nextBot, .previousBot: .go
    }
  }

  public var title: LocalizedStringResource {
    switch self {
    case .settings: "Settings…"
    case .newTalk: "New Talk"
    case .newWindow: "Open in New Window"
    case .newBot: "New Bot…"
    case .addDevice: "Add a Device…"
    case .goTo: "Go to…"
    case .find: "Find in Talk…"
    case .findNext: "Find Next"
    case .stop: "Stop"
    case .notNow: "Not Now…"
    case .pause: "Pause Everything…"
    case .bigger: "Bigger"
    case .smaller: "Smaller"
    case .usualSize: "Usual Size"
    case .unread: "Unread Only"
    case .sidebar: "Show or Hide Sidebar"
    case .computer: "Computer"
    case .closePanel: "Close Panel"
    case .pinBot: "Pin or Unpin Bot"
    case .botUp: "Move Bot Up"
    case .botDown: "Move Bot Down"
    case .inbox: "Needs You"
    case .rooms: "Rooms"
    case .write: "Write"
    case .talk: "Start or Stop Talking"
    case .liveTalk: "Start or End Live Talk"
    case .meeting: "Start or End Meeting Notes"
    case .nextBot: "Next Bot"
    case .previousBot: "Previous Bot"
    }
  }

  /// "Usual Size" keeps Command 0, as section 10 of the design has it and every other Mac app does, so "Needs You" is on J.
  public var key: MacKey? {
    switch self {
    case .settings: MacKey(",")
    case .newTalk: MacKey("n")
    case .newWindow: MacKey("n", [.command, .option])
    case .newBot: MacKey("n", [.command, .shift])
    case .addDevice: nil
    case .goTo: MacKey("k")
    case .find: MacKey("f")
    case .findNext: MacKey("g")
    case .stop: MacKey(".")
    case .notNow: MacKey("d")
    case .pause: MacKey("p", [.command, .shift])
    case .bigger: MacKey("+")
    case .smaller: MacKey("-")
    case .usualSize: MacKey("0")
    case .unread: MacKey("u", [.command, .shift])
    case .sidebar: MacKey("s", [.command, .control])
    case .computer: MacKey("i", [.command, .option])
    case .closePanel: MacKey("w", [.command, .option])
    case .pinBot: MacKey("p", [.command, .option])
    case .botUp: MacKey(KeyEquivalent.upArrow.character, [.command, .control])
    case .botDown: MacKey(KeyEquivalent.downArrow.character, [.command, .control])
    case .inbox: MacKey("j")
    case .rooms: MacKey("r")
    case .write: MacKey("l")
    case .talk: MacKey("t", [.command, .shift])
    case .liveTalk: MacKey("t", [.command, .option])
    // With the option key the letter M puts away every window.
    case .meeting: MacKey("m", [.command, .shift])
    case .nextBot: MacKey(KeyEquivalent.downArrow.character, [.command, .option])
    case .previousBot: MacKey(KeyEquivalent.upArrow.character, [.command, .option])
    }
  }

  /// The bots in the order of the sidebar.
  public static func bot(_ index: Int) -> MacKey { MacKey(Character(String(index + 1))) }
  public static let mostBots = 9
}

/// The keys inside the quick question, which has no menu of its own.
public enum QuickKey: String, CaseIterable, Identifiable, Sendable {
  case bot, space, attach, window, kept

  public var id: String { rawValue }
  public var key: MacKey {
    switch self {
    case .bot: MacKey("b")
    case .space: MacKey("s")
    case .attach: MacKey("o")
    case .window: MacKey("o", [.command, .shift])
    case .kept: MacKey("[")
    }
  }
  public var title: LocalizedStringResource {
    switch self {
    case .bot: "Choose the bot"
    case .space: "Choose the space"
    case .attach: "Add files"
    case .window: "Open in window"
    case .kept: "The one before"
    }
  }
}

extension Desk {
  /// Why nothing would happen, in words for the menu and the list. Nil: it can be done now.
  public func reason(against command: MacCommand) -> LocalizedStringResource? {
    // The letters can grow on a sheet too.
    if isSigning, command.needsOpenApp { return "Answer the open request first" }
    // A window of its own may stand there without the main one.
    if isOwnInFront, command == .find || command == .findNext { return reasonNotToFind(command) }
    if hasOtherInFront, command == .stop { return reasonNotToStop }
    guard roster != nil, spot != nil else {
      return command.needsOpenApp ? "Xinu Bot is not open" : nil
    }
    switch command {
    case .newTalk, .write, .talk, .liveTalk: return isInTalk ? nil : "Open a talk first"
    case .find, .findNext: return reasonNotToFind(command)
    case .newWindow: return ownWindow == nil ? "Open a talk or Needs You first" : nil
    case .addDevice, .rooms: return hasRooms ? nil : "There are no rooms yet"
    case .stop: return reasonNotToStop
    case .notNow: return toPutOff == nil ? "Nothing here can wait" : nil
    case .pause:
      guard let workspace = roster?.workspace else { return "Xinu Bot is not open" }
      if workspace.link == .paused { return "Everything is paused" }
      return workspace.link == .live ? nil : "Your Mac cannot be reached"
    case .computer:
      return isInTalk && hasScreen(Self.computer) ? nil : "Open a talk first"
    case .closePanel: return isPlain ? "No panel is open" : nil
    case .pinBot: return bot == nil ? "Open a talk first" : nil
    case .botUp: return reasonNotToMove(-1)
    case .botDown: return reasonNotToMove(1)
    default: return nil
    }
  }

  private var reasonNotToStop: LocalizedStringResource? {
    runToStop == nil ? "Nothing is at work here" : nil
  }

  private func reasonNotToFind(_ command: MacCommand) -> LocalizedStringResource? {
    guard let find = findInFront else { return "Open a talk first" }
    return command == .findNext && find.words.isEmpty ? "Nothing is looked for" : nil
  }

  /// What the middle shows, when it can have a window of its own. A kept view has another one, with its own way in.
  public var ownWindow: OwnWindow? {
    switch spot {
    case .thread(let id): .thread(id)
    case .inbox: .inbox
    default: nil
    }
  }

  /// What works in the talk of the window in front. One where nothing works stops nothing in another.
  var runToStop: (run: RunId, thread: ThreadId)? {
    guard case .thread(let id)? = hasOtherInFront ? ownFront : ownWindow,
      let run = roster?.threads[id]?.run, run.isActive
    else { return nil }
    return (run.id, id)
  }

  /// The first thing in "Needs you" that can be answered with "Not now".
  var toPutOff: (card: CardRecord, action: CardAction)? {
    guard spot == .inbox, let roster, let stage else { return nil }
    for card in roster.needs where !putOff.contains(card.id) {
      if let action = stage.notNow(for: card, in: roster.workspace) { return (card, action) }
    }
    return nil
  }

  public func stopRun() {
    guard !isSigning, let (run, thread) = runToStop, let workspace = roster?.workspace else {
      return
    }
    Task { [stage] in
      do { try await workspace.cancel(run: run, in: thread) } catch {
        stage?.problem = Words.problem(error)
      }
    }
  }

  /// Both are asked once more in the window before anything happens.
  public func askToPutOff() {
    guard !isSigning, let (card, _) = toPutOff else { return }
    asks = .notNow(card)
  }
  public func askToPause() { if !isSigning { asks = .pause } }
}

/// What can stand in a window of its own beside the main one.
public enum OwnWindow: Hashable, Sendable {
  case thread(ThreadId)
  case inbox

  /// It is written down for the next start, and holds an id and no name.
  public var id: String {
    switch self {
    case .thread(let id): "thread:\(id)"
    case .inbox: "inbox"
    }
  }

  public init?(id: String) {
    if id == "inbox" {
      self = .inbox
    } else if id.hasPrefix("thread:"), id.count > 7 {
      self = .thread(String(id.dropFirst(7)))
    } else {
      return nil
    }
  }
}

extension MacCommand {
  /// The size of the letters can be changed on every page.
  var needsOpenApp: Bool { ![.bigger, .smaller, .usualSize, .sidebar].contains(self) }
}
