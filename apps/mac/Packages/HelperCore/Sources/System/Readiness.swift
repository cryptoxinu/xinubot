import CoreGraphics
import Foundation
import XinuProtocol

/// How the Mac is set for being left alone (L85b, rule 8). It reads with status calls only and judges nothing: the daemon
/// does, and only the owner changes a setting (SEC-340). What could not be read is null.
public struct Readiness: Sendable {
  let commands: any CommandRunner
  let lidClosed: @Sendable () -> Bool?
  let hasDisplay: @Sendable () -> Bool?

  public init(
    commands: any CommandRunner, lidClosed: @escaping @Sendable () -> Bool?,
    hasDisplay: @escaping @Sendable () -> Bool? = Readiness.hasOuterDisplay
  ) {
    self.commands = commands
    self.lidClosed = lidClosed
    self.hasDisplay = hasDisplay
  }

  public func read() async -> ReadinessResult {
    async let set = commands.run("/usr/bin/pmset", ["-g", "custom"])
    async let door = commands.run("/bin/launchctl", ["print", "system/com.openssh.sshd"])
    let plugged = Self.whilePlugged(await set)
    return ReadinessResult(
      sleepAfterMinutes: Nullable(plugged["sleep"]), lidClosed: Nullable(lidClosed()),
      hasDisplay: Nullable(hasDisplay()),
      restartsAfterPowerCut: Nullable(plugged["autorestart"].map { $0 != 0 }),
      loginDoorOpen: Nullable(Self.isOpen(await door)))
  }

  /// The numbers under "AC Power:". The part for the battery has the same names with other values.
  static func whilePlugged(_ answer: CommandResult?) -> [String: Int] {
    guard let answer, answer.status == 0 else { return [:] }
    var (found, isIn): ([String: Int], Bool) = ([:], false)
    for line in answer.output.split(separator: "\n") {
      guard line.first == " " else {
        isIn = line.hasPrefix("AC Power:")
        continue
      }
      let words = line.split(separator: " ")
      guard isIn, words.count >= 2, let value = Int(words[1]) else { continue }
      found[String(words[0])] = value
    }
    return found
  }

  /// launchctl ends with 113 when there is no such job.
  private static func isOpen(_ answer: CommandResult?) -> Bool? {
    switch answer?.status {
    case 0: true
    case 113: false
    default: nil
    }
  }

  /// A display beside the one of the Mac itself.
  public static let hasOuterDisplay: @Sendable () -> Bool? = {
    var count: UInt32 = 0
    guard CGGetOnlineDisplayList(0, nil, &count) == .success else { return nil }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetOnlineDisplayList(count, &ids, &count) == .success else { return nil }
    return ids.prefix(Int(count)).contains { CGDisplayIsBuiltin($0) == 0 }
  }
}

extension ReadinessResult {
  public static let unread = ReadinessResult(
    sleepAfterMinutes: .null, lidClosed: .null, hasDisplay: .null, restartsAfterPowerCut: .null,
    loginDoorOpen: .null)
}

extension Nullable {
  init(_ value: Value?) { self = value.map(Nullable.value) ?? .null }
}
