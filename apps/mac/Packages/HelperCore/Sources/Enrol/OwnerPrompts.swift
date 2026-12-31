import Foundation

/// What a window asks. The texts are made here, so that nothing the daemon says is shown as ours.
public enum OwnerQuestion: Sendable, Equatable {
  case pair(name: String, kind: String, digits: String, canApprove: Bool)
  case offer(name: String, digits: String, until: Date)
  case resume
  case start
  case switchOn(namespace: String)
  case administrators(Set<String>)
  /// From the backup of this moment.
  case restore(Date)
  /// The same backup without so many files, which the window names.
  case restoreWithout(files: Int, Date)
  case acceptRestore
  /// Back to what was here before the restore.
  case giveUpRestore
  /// Copies go to this folder. With a new key it comes on the screen after this (R-546).
  case backUp(to: String, newKey: Bool)
  case stopBackups
  /// What a restore had put aside at this moment.
  case deleteAside(Date)
  case keepBackup(Date)
  case deleteBackup(Date)
  /// The bot's own Mac (L60, rules 2 and 14).
  case makeMac
  case resetMac
  /// Only back to the copy of before the code of others last ran there (L60c).
  case rewindMac
  case deleteMac
}

/// A window that needs "Confirm" and then Touch ID, Apple Watch or the account password.
public protocol OwnerPrompts: Sendable {
  /// False when the owner declined or closed it. It closes itself when the task is cancelled.
  func confirm(_ question: OwnerQuestion) async throws -> Bool
}

/// Gives a piece of work up when the Mac locks before it is done. It looks each second.
func whileUnlocked<T: Sendable>(
  _ clock: any HostClock, _ isLocked: @escaping @Sendable () -> Bool,
  _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
  try await withThrowingTaskGroup(of: T.self) { group in
    group.addTask(operation: work)
    group.addTask {
      while !isLocked() { try await clock.sleep(seconds: 1) }
      throw HelperFailure(.hostLocked, "the Mac is locked")
    }
    defer { group.cancelAll() }
    guard let first = try await group.next() else { throw CancellationError() }
    return first
  }
}

/// Takes a question back when the Mac locks, so that nothing of it stands behind the lock or on it.
struct UnlockedPrompts: OwnerPrompts {
  let inner: any OwnerPrompts
  let clock: any HostClock
  let isLocked: @Sendable () -> Bool

  func confirm(_ question: OwnerQuestion) async throws -> Bool {
    let locked = HelperFailure(.hostLocked, "the Mac is locked")
    guard !isLocked() else { throw locked }
    let yes = try await whileUnlocked(clock, isLocked) { try await inner.confirm(question) }
    guard !isLocked() else { throw locked }
    return yes
  }
}

/// One line of text from elsewhere, without marks that turn or hide text.
public func plainLine(_ text: String) -> String {
  let plain = text.unicodeScalars.filter {
    switch $0.properties.generalCategory {
    case .control, .format, .lineSeparator, .paragraphSeparator, .privateUse, .surrogate: false
    default: true
    }
  }
  return String(String.UnicodeScalarView(plain)).trimmingCharacters(in: .whitespaces)
}

/// A name that another device gave itself.
public func shownName(_ name: String) -> String {
  let text = plainLine(name)
  return text.isEmpty ? "A device without a name" : String(text.prefix(64))
}
