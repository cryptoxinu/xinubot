import Foundation
import XinuProtocol

public enum Permission: String, Sendable {
  case ok, missing
  case notAsked = "not_asked"
  case notNeeded = "not_needed"
}

/// The rights that macOS gives to the app. `status` never shows a prompt; only `ask` does, after the owner's click.
public protocol Permissions: Sendable {
  func status(_ namespace: String) -> Permission
  func ask(_ namespace: String) async -> Bool
}

/// One switch for each namespace, off at first (R-118). Only the windows of the app turn one on.
public struct Switches: Sendable {
  public static let namespaces = [
    "apple.calendar", "apple.contacts", "apple.messages", "apple.notes", "apple.reminders",
    "backup", "cred", "desktop", "files", "node",
  ]
  /// Not a namespace: whether a grant is enough for a text.
  public static let textGrants = AuthorityVerifier.textGrants

  private let state: StateBox
  private let permissions: any Permissions
  private let prompts: any OwnerPrompts

  public init(state: StateBox, permissions: any Permissions, prompts: any OwnerPrompts) {
    self.state = state
    self.permissions = permissions
    self.prompts = prompts
  }

  public func isOn(_ name: String) -> Bool { state.now.switches.contains(name) }

  /// The window for backups has its own question, which names the folder.
  public func turnOnBackup() throws { try state.change { $0.switches.insert("backup") } }

  /// "Grant": on, with the prompt of the system or local authentication in the same click. False when it stayed off.
  public func turnOn(_ name: String) async throws -> Bool {
    guard Self.namespaces.contains(name) || name == Self.textGrants else {
      throw HelperFailure(.notFound, "no such switch")
    }
    guard try await mayTurnOn(name) else { return false }
    try state.change { $0.switches.insert(name) }
    return true
  }

  private func mayTurnOn(_ name: String) async throws -> Bool {
    if name == "cred" || name == Self.textGrants {
      return try await prompts.confirm(.switchOn(namespace: name))
    }
    switch permissions.status(name) {
    case .ok: return true
    case .notNeeded: return try await prompts.confirm(.switchOn(namespace: name))
    case .missing, .notAsked: return await permissions.ask(name)
    }
  }

  /// Taking a right away needs nothing, but for the backups: without them the next loss is for good (R-546). False when it
  /// stayed on.
  public func turnOff(_ name: String) async throws -> Bool {
    if name == "backup", isOn(name) {
      guard try await prompts.confirm(.stopBackups) else { return false }
    }
    try state.change { state in _ = state.switches.remove(name) }
    return true
  }

  public func rows() -> [HelperNamespace] {
    let on = state.now.switches
    return Self.namespaces.map { name in
      HelperNamespace(
        name: name, switchOn: on.contains(name),
        permission: .init(rawValue: permissions.status(name).rawValue))
    }
  }
}
