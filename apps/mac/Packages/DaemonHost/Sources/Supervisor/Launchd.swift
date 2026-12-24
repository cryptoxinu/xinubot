import Darwin
import HelperCore

/// The jobs of this account at launchd. Each question can have no answer; nobody then takes one for granted.
public protocol Launchd: Sendable {
  /// It is not started again, now or at login, until `enable`. False when launchd did not say yes.
  func disable(_ label: String) async -> Bool
  func enable(_ label: String) async -> Bool
  /// Ends the job and unloads it. What became of it, `isLoaded` says.
  func unload(_ label: String) async
  func isLoaded(_ label: String) async -> Bool?
  func isDisabled(_ label: String) async -> Bool?
}

public struct SystemLaunchd: Launchd {
  private let commands: any CommandRunner
  /// Its commands end within seconds, so that one that hangs does not hold up a Stop.
  public init(commands: any CommandRunner = SystemCommands(patience: 5, grace: 0.5)) {
    self.commands = commands
  }

  private func run(_ words: String...) async -> CommandResult? {
    await commands.run("/bin/launchctl", words)
  }
  private func job(_ label: String) -> String { "gui/\(getuid())/\(label)" }

  public func disable(_ label: String) async -> Bool {
    await run("disable", job(label))?.status == 0
  }
  public func enable(_ label: String) async -> Bool {
    await run("enable", job(label))?.status == 0
  }
  public func unload(_ label: String) async { _ = await run("bootout", job(label)) }

  public func isLoaded(_ label: String) async -> Bool? {
    switch await run("print", job(label))?.status {
    case 0: true
    // No such job, and nobody of this account is logged in at the screen.
    case 113, 112: false
    default: nil
    }
  }

  /// Read for the account rather than for its screen, as the list is the same and is there without a login at the screen.
  public func isDisabled(_ label: String) async -> Bool? {
    guard let answer = await run("print-disabled", "user/\(getuid())"), answer.status == 0,
      answer.output.contains("disabled services = {")
    else { return nil }
    let line = answer.output.split(separator: "\n").first { $0.contains("\"\(label)\" =>") }
    guard let line else { return false }
    let word = line.split(separator: " ").last
    return word == "disabled" ? true : word == "enabled" ? false : nil
  }

  /// Starts the job now. False when launchd does not know it or did not answer.
  public func begin(_ label: String) async -> Bool {
    await run("kickstart", job(label))?.status == 0
  }
}
