import Foundation
import XinuProtocol
import XinuStore

/// The owner's rules as `GET /policy` tells them: what is in force, and what waits for a signature.
public struct Rules: Codable, Equatable, Sendable {
  public struct Item: Codable, Equatable, Sendable {
    public let kind: String
    public let key: String
    public let value: JSONValue
    /// False when its signature no longer holds. It then gives nobody anything.
    public let counts: Bool

    public init(kind: String, key: String, value: JSONValue, counts: Bool = true) {
      (self.kind, self.key, self.value, self.counts) = (kind, key, value, counts)
    }
  }

  /// A change that waits, with the text whose digest gets signed.
  public struct Change: Codable, Equatable, Sendable {
    public let pendingId: ProposalId
    public let diff: String
    public let diffDigest: Sha256
    /// A folder and a permission are signed as what they are, and have none.
    public let policyVersion: Int?
    public let automations: [AutomationRef]?

    public init(
      pendingId: ProposalId, diff: String, diffDigest: Sha256, policyVersion: Int?,
      automations: [AutomationRef]? = nil
    ) {
      (self.pendingId, self.diff, self.diffDigest) = (pendingId, diff, diffDigest)
      (self.policyVersion, self.automations) = (policyVersion, automations)
    }
  }

  public struct FullAccess: Codable, Equatable, Sendable {
    /// What a change names to turn it on. Nil: this version of the daemon has no list of it.
    public let manifest: Sha256?

    public init(manifest: Sha256?) { self.manifest = manifest }
  }

  public let items: [Item]
  public let pending: [Change]
  public let fullAccess: FullAccess?

  public init(items: [Item], pending: [Change] = [], fullAccess: FullAccess? = nil) {
    (self.items, self.pending, self.fullAccess) = (items, pending, fullAccess)
  }
}

extension Workspace {
  public func rules() async throws -> Rules {
    try JSONDecoder().decode(Rules.self, from: await engine.read("/policy"))
  }

  /// Asks for a change of settings. One that only takes away from what bots may do holds at once, and the answer says
  /// so. Any other waits for `submit` with the digest of its text.
  public func change(settings: [(key: String, value: JSONValue)]) async throws
    -> PolicyPendingAnswer
  {
    let items = settings.map {
      JSONValue.object([
        "kind": .string("thing_setting"), "key": .string($0.key), "value": $0.value,
      ])
    }
    let answer = try await now(
      Mutation(kind: .other, route: "POST /policy/pending", body: ["items": .array(items)]))
    guard let waiting: PolicyPendingAnswer = Lenient.decode(answer) else {
      throw DaemonError.unreadable
    }
    return waiting
  }
}
