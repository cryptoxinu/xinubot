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
    "apple.calendar", "apple.contacts", "apple.messages", "backup", "desktop", "files", "node",
  ]
  /// Not a namespace: whether a grant is enough for a text.
  public static let textGrants = AuthorityVerifier.textGrants
  /// Not a namespace either: whether texts leave from this Mac. The first one goes to the owner, as a test.
  public static let texting = "send.apple.messages"

  private let state: StateBox
  private let permissions: any Permissions
  private let prompts: any OwnerPrompts
  private let texts: TextProof?

  public init(
    state: StateBox, permissions: any Permissions, prompts: any OwnerPrompts,
    texts: TextProof? = nil
  ) {
    self.state = state
    self.permissions = permissions
    self.prompts = prompts
    self.texts = texts
  }

  public func isOn(_ name: String) -> Bool {
    // After a new version of macOS it needs its test once more, so its button is there again.
    if name == Self.texting { return texts?.isGood ?? false }
    return state.now.switches.contains(name)
  }

  /// The window for backups has its own question, which names the folder.
  public func turnOnBackup() throws { try state.change { $0.switches.insert("backup") } }

  /// "Grant": on, with the prompt of the system or local authentication in the same click. False when it stayed off.
  public func turnOn(_ name: String) async throws -> Bool {
    guard Self.namespaces.contains(name) || [Self.textGrants, Self.texting].contains(name) else {
      throw HelperFailure(.notFound, "no such switch")
    }
    guard try await mayTurnOn(name) else { return false }
    try state.change { $0.switches.insert(name) }
    return true
  }

  private func mayTurnOn(_ name: String) async throws -> Bool {
    if name == Self.textGrants {
      return try await prompts.confirm(.switchOn(namespace: name))
    }
    if name == Self.texting {
      guard let texts, try await prompts.confirm(.switchOn(namespace: name)) else { return false }
      try await texts.prove()
      return true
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
