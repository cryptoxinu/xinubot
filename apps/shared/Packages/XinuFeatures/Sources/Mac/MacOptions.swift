import Foundation
import Observation
import SwiftUI

/// The keys that open the quick question from any app.
public struct HotKey: Codable, Hashable, Sendable {
  /// As the keyboard counts it, so that it stays the same key under another layout.
  public let code: UInt32
  /// Of `EventModifiers`.
  public let held: Int
  /// What stands on the key.
  public let name: String

  public init(code: UInt32, held: EventModifiers, name: String) {
    (self.code, self.held, self.name) = (code, held.rawValue, name)
  }

  public static let standard = HotKey(code: 49, held: [.control, .option], name: "Space")

  public var modifiers: EventModifiers { EventModifiers(rawValue: held) }
  public var words: String { MacKey.held(modifiers) + name }

  /// Without one of the two it would take a letter away from every other app.
  public var isAllowed: Bool { modifiers.contains(.command) || modifiers.contains(.control) }
}

/// Whether the system opens the app when the owner logs in.
public enum LoginState: Sendable { case off, on, waitsForSystem }

/// What the app can say to the system about it. A test says it to nobody.
@MainActor
public struct LoginWay {
  let state: () -> LoginState
  let turn: (Bool) throws -> Void
  let showSettings: () -> Void

  public init(
    state: @escaping () -> LoginState, turn: @escaping (Bool) throws -> Void,
    showSettings: @escaping () -> Void
  ) {
    (self.state, self.turn, self.showSettings) = (state, turn, showSettings)
  }
}

/// How the app stands around on this Mac: its item in the menu bar, the keys of the quick question, and whether it opens
/// at login. Nothing of it is private and nothing of it leaves this Mac.
@MainActor @Observable
public final class MacOptions {
  private enum Key {
    static let item = "menuBarItem"
    static let hotKey = "quickQuestionKeys"
    static let askedLogin = "askedAboutLogin"
  }

  public enum KeyAnswer: Sendable { case held, taken }

  public private(set) var showsItem: Bool
  public private(set) var hotKey: HotKey
  /// Why the keys do nothing, or why the last ones were not taken.
  public private(set) var hotKeyProblem: String?
  /// The next combination that is pressed becomes the one.
  public private(set) var isRecording = false
  /// The line about the login stands in the panel.
  public private(set) var asksLogin = false
  public private(set) var login: LoginState
  public private(set) var loginProblem: String?

  @ObservationIgnored private let defaults: UserDefaults?
  @ObservationIgnored private let way: LoginWay
  /// Tells the system about the keys. The app sets it, and is told of nothing before that.
  @ObservationIgnored private var hold: (HotKey) -> KeyAnswer = { _ in .held }

  public init(defaults: UserDefaults?, login way: LoginWay) {
    self.defaults = defaults
    self.way = way
    showsItem = defaults?.object(forKey: Key.item) as? Bool ?? true
    hotKey =
      defaults?.data(forKey: Key.hotKey)
      .flatMap { try? JSONDecoder().decode(HotKey.self, from: $0) }
      .flatMap { $0.isAllowed ? $0 : nil } ?? .standard
    login = way.state()
  }

  public func show(item: Bool) {
    showsItem = item
    defaults?.set(item, forKey: Key.item)
  }

  // MARK: The keys

  public func holdKeys(with hold: @escaping (HotKey) -> KeyAnswer) {
    self.hold = hold
    hotKeyProblem = hold(hotKey) == .held ? nil : Self.isTaken(hotKey)
  }

  public func record(_ on: Bool) {
    isRecording = on
    if on { hotKeyProblem = nil }
  }

  /// One that is refused or taken changes nothing: the keys from before go on working.
  public func take(_ new: HotKey) {
    guard new.isAllowed else {
      hotKeyProblem = String(localized: "Hold Command or Control with it.")
      return
    }
    isRecording = false
    guard hold(new) == .held else {
      hotKeyProblem = Self.isTaken(new)
      _ = hold(hotKey)
      return
    }
    (hotKey, hotKeyProblem) = (new, nil)
    defaults?.set(try? JSONEncoder().encode(new), forKey: Key.hotKey)
  }

  private static func isTaken(_ key: HotKey) -> String {
    String(localized: "\(key.words) belongs to something else on this Mac. Choose other keys.")
  }

  // MARK: The login

  /// The last window closed. Asked once in the life of this app on this Mac, and never while the item is hidden. True:
  /// the panel should open with the line.
  public func lastWindowClosed() -> Bool {
    readLogin()
    guard showsItem, login == .off, defaults?.bool(forKey: Key.askedLogin) != true else {
      return false
    }
    defaults?.set(true, forKey: Key.askedLogin)
    asksLogin = true
    return true
  }

  /// The owner said it to a bot in the app. It raises the same line and does nothing by itself: the words could be part
  /// of something else.
  public func heard(_ words: String) -> Bool {
    guard LoginWords.isAbout(words) else { return false }
    asksLogin = true
    return true
  }

  public func answerLogin(_ yes: Bool) {
    asksLogin = false
    defaults?.set(true, forKey: Key.askedLogin)
    turnLogin(yes)
  }

  public func turnLogin(_ on: Bool) {
    readLogin()
    loginProblem = nil
    guard on != (login != .off) else { return }
    do { try way.turn(on) } catch {
      loginProblem = String(localized: "The system did not take it. Try again in System Settings.")
    }
    readLogin()
  }

  /// It can be changed in System Settings too.
  public func readLogin() { login = way.state() }
  public func showLoginSettings() { way.showSettings() }
}

/// "open at login", said to a bot: the whole message, or it is about something else.
enum LoginWords {
  private static let all: Set<String> = [
    "open at login", "open when i log in", "start at login",
    "don't open at login", "do not open at login", "dont open at login",
    "don't open when i log in", "don't start at login", "do not start at login",
  ]

  static func isAbout(_ words: String) -> Bool {
    all.contains(
      words.lowercased().replacing("’", with: "'")
        .trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
    )
  }
}

extension EnvironmentValues {
  /// Only the Mac app has them.
  @Entry public var macOptions: MacOptions?
  /// A file that the system gave the window for the Dock icon.
  @Entry public var takesFile: (@MainActor (URL) -> Void)?
  /// What the owner sent from this device, right after they did.
  @Entry public var saidHere: (@MainActor (String) -> Void)?
}

extension EnvironmentValues {
  @Entry public var workJournal: (@MainActor @Sendable () -> AnyView)?
}
