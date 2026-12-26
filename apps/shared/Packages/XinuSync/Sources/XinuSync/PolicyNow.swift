import Foundation
import XinuProtocol
import XinuSigning

/// The policy as the daemon has it, as far as the app shows it: what is in force, and what waits for the owner.
public struct PolicyNow: Codable, Sendable, Equatable {
  public struct Item: Codable, Sendable, Equatable {
    public var kind: String
    public var key: String
    public var value: JSONValue
    /// False while its signature is worth nothing: the key behind it has ended, or it came from a backup.
    public var counts: Bool?

    public init(kind: String, key: String, value: JSONValue) {
      (self.kind, self.key, self.value) = (kind, key, value)
    }
  }

  public struct Folder: Codable, Sendable, Equatable, Identifiable {
    public var folderId: FolderId
    public var space: Slug
    public var label: String
    public var id: FolderId { folderId }

    public init(folderId: FolderId, space: Slug, label: String) {
      (self.folderId, self.space, self.label) = (folderId, space, label)
    }
  }

  /// One change: its items, and the text whose digest the owner signs.
  public struct Change: Codable, Sendable, Equatable, Identifiable {
    public var pendingId: ProposalId
    public var diff: String
    public var diffDigest: Sha256
    public var policyVersion: Int?
    public var items: [Item]?
    public var automations: [AutomationRef]?
    /// The same in plain sentences. They are shown and never signed.
    public var words: [String]?
    public var id: ProposalId { pendingId }

    public init(
      pendingId: ProposalId, diff: String, diffDigest: Sha256, policyVersion: Int? = nil,
      items: [Item]? = nil, automations: [AutomationRef]? = nil,
      words: [String]? = nil
    ) {
      (self.pendingId, self.diff, self.diffDigest) = (pendingId, diff, diffDigest)
      (self.policyVersion, self.items, self.automations) = (policyVersion, items, automations)
      self.words = words
    }

    /// Whether its text is the one that this digest stands for.
    public func says(_ digest: Sha256) -> Bool { digest == diffDigest && sha256Hex(diff) == digest }
  }

  public var policyVersion: Int
  public var items: [Item]
  public var pending: [Change]
  public var folders: [Folder]?

  public init(policyVersion: Int, items: [Item], pending: [Change], folders: [Folder]? = nil) {
    (self.policyVersion, self.items) = (policyVersion, items)
    (self.pending, self.folders) = (pending, folders)
  }
}

extension PolicyNow {
  /// Accepted risk 20: a Mac on which Xinu Host runs may sign too. The owner signed that on another device.
  var letsHostApprove: Bool {
    items.contains {
      $0.key == "mac_approval_on_host" && $0.value == .string("allow") && $0.counts != false
    }
  }
}

extension Workspace {
  /// Read from the daemon each time. The app keeps nothing of it.
  public func policy() async throws -> PolicyNow {
    let data = try await engine.read("/policy")
    guard let policy = try? JSONDecoder().decode(PolicyNow.self, from: data) else {
      throw DaemonError.unreadable
    }
    return policy
  }
}
