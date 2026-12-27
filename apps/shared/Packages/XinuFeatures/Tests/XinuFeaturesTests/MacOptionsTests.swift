import Foundation
import Testing

@testable import XinuFeatures

/// What the app remembers about its item, its keys and the login.
@MainActor @Suite final class LoginAskedOnceTests {
  private let suite = UUID().uuidString
  private let defaults: UserDefaults
  /// Stands for the list of the system.
  private var state = LoginState.off
  private var fails = false

  init() throws { defaults = try #require(UserDefaults(suiteName: suite)) }
  isolated deinit { defaults.removePersistentDomain(forName: suite) }

  private struct Refused: Error {}

  private func options() -> MacOptions {
    MacOptions(
      defaults: defaults,
      login: LoginWay(
        state: { self.state },
        turn: { if self.fails { throw Refused() } else { self.state = $0 ? .on : .off } },
        showSettings: {}))
  }

  @Test func theLastWindowAsksOnceInAllStarts() {
    let options = options()
    #expect(options.login == .off, "off until the owner turns it on")
    #expect(options.lastWindowClosed() && options.asksLogin)
    options.answerLogin(false)
    #expect(!options.asksLogin && state == .off)
    #expect(!options.lastWindowClosed())
    #expect(!self.options().lastWindowClosed(), "nor after the next start")
  }

  /// Whoever looks away is not asked again either.
  @Test func alsoWithoutAnAnswer() {
    #expect(options().lastWindowClosed())
    #expect(!options().lastWindowClosed())
  }

  @Test func nothingIsAskedWithoutTheItemOrWhenItIsOn() {
    let options = options()
    options.show(item: false)
    #expect(!options.lastWindowClosed())
    options.show(item: true)
    state = .on
    #expect(!options.lastWindowClosed())
    state = .off
    #expect(options.lastWindowClosed(), "it was not asked before")
  }

  @Test func wordsToABotRaiseTheLineAndTurnNothing() {
    let options = options()
    _ = options.lastWindowClosed()
    options.answerLogin(false)
    #expect(options.heard("Don’t open at login."))
    #expect(options.asksLogin && state == .off)
    options.answerLogin(true)
    #expect(state == .on && options.login == .on)
    #expect(options.heard(" open at login ") && state == .on)
    #expect(!options.heard("Which apps open at login on my old Mac?"))
  }

  @Test func aRefusalOfTheSystemIsSaid() {
    let options = options()
    fails = true
    options.turnLogin(true)
    #expect(options.login == .off && options.loginProblem != nil)
  }

  // MARK: The keys of the quick question

  @Test func keysWithoutCommandOrControlAreRefused() {
    let options = options()
    options.record(true)
    options.take(HotKey(code: 0, held: [.option, .shift], name: "A"))
    #expect(options.hotKey == .standard && options.hotKeyProblem != nil && options.isRecording)
  }

  @Test func takenKeysAreSaidAndTheOldOnesGoOn() {
    let options = options()
    let taken = HotKey(code: 49, held: .command, name: "Space")
    var held: [HotKey] = []
    options.holdKeys {
      held.append($0)
      return $0 == taken ? .taken : .held
    }
    options.take(taken)
    #expect(options.hotKey == .standard && held.last == .standard)
    #expect(options.hotKeyProblem?.contains("⌘Space") == true)
    let free = HotKey(code: 38, held: [.command, .option], name: "J")
    options.take(free)
    #expect(options.hotKey == free && options.hotKeyProblem == nil)
    #expect(self.options().hotKey == free, "kept on this Mac")
  }
}
