import Foundation
import XinuProtocol
import XinuStore

/// The owner's rules as `GET /policy` tells them: what is in force, and what waits for a signature.
public struct Rules: Codable, Equatable, Sendable {
  public struct Item: Codable, Equatable, Sendable, Identifiable {
    public let kind: String
    public let key: String
    public let value: JSONValue
    /// False when its signature no longer holds. It then gives nobody anything.
    public let counts: Bool
    /// What it does, as the daemon says it in a sentence.
    public let words: String?
    /// Why it does not count, as `not_confirmed` or `unsigned`.
    public let why: String?
    public var id: String { "\(kind) \(key)" }

    public init(
      kind: String, key: String, value: JSONValue, counts: Bool = true, words: String? = nil,
      why: String? = nil
    ) {
      (self.kind, self.key, self.value, self.counts) = (kind, key, value, counts)
      (self.words, self.why) = (words, why)
    }
  }

  /// A "Never" of the owner's. The bot does not even ask.
  public struct Denial: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let tool: String
    public let operation: String
    /// Nil: every bot.
    public let bot: Slug?
    public let since: Millis
    /// Whom or what it is about. One of a kind that nobody here knows is still shown and can be taken back.
    public let subject: JSONValue
    /// Nil: exactly the one act that was refused, or something of a newer daemon.
    public var about: Subject? { Lenient.decode(subject) }

    public init(
      id: String, tool: String, operation: String, bot: Slug?, since: Millis, subject: JSONValue
    ) {
      (self.id, self.tool, self.operation) = (id, tool, operation)
      (self.bot, self.since, self.subject) = (bot, since, subject)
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

  /// What the choice of full access comes to now, as the daemon says it. No app works it out for itself.
  public struct FullAccess: Codable, Equatable, Sendable {
    public enum Holds: String, Codable, Sendable {
      case none, full
      case askFirst = "ask_first"
      /// Signed for a list that this version of the daemon does not have. It turns nothing on.
      case otherVersion = "other_version"

      /// What a later daemon says and nobody here knows is not taken for a yes.
      public init(from decoder: any Decoder) throws {
        let word = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: word) ?? .otherVersion
      }
    }

    public struct Standing: Codable, Equatable, Sendable {
      public let holds: Holds
      /// This version can do more than was signed for. Until it is signed, what is new asks.
      public let news: Bool

      public init(_ holds: Holds, news: Bool = false) { (self.holds, self.news) = (holds, news) }
    }

    public struct OfBot: Codable, Equatable, Sendable {
      public let bot: Slug
      /// It has a choice of its own, and does not follow that of every bot.
      public let own: Bool
      public let holds: Holds
      public let news: Bool
      /// Its mode is to only look things up. That comes before full access, which waits until the mode is another.
      public let onlyReads: Bool?

      public init(_ bot: Slug, own: Bool, _ standing: Standing, onlyReads: Bool? = nil) {
        (self.bot, self.own, self.onlyReads) = (bot, own, onlyReads)
        (self.holds, self.news) = (standing.holds, standing.news)
      }
    }

    /// What a change names to turn it on. Nil: this version of the daemon has no list of it.
    public let manifest: Sha256?
    /// Whether anything it turns on reaches other people.
    public let reaches: Bool
    public let every: Standing
    public let bots: [OfBot]

    public init(
      manifest: Sha256?, reaches: Bool = false, every: Standing = Standing(.none),
      bots: [OfBot] = []
    ) {
      (self.manifest, self.reaches, self.every, self.bots) = (manifest, reaches, every, bots)
    }
  }

  /// A folder of the Mac that bots may use, in one space.
  public struct Folder: Codable, Equatable, Sendable, Identifiable {
    public let folderId: FolderId
    public let space: Slug
    public let label: String
    public let path: String
    /// "read" or "write". Any other word is not taken for a yes to changes.
    public let access: String
    public var id: FolderId { folderId }
    public var mayWrite: Bool { access == "write" }

    public init(folderId: FolderId, space: Slug, label: String, path: String, access: String) {
      (self.folderId, self.space, self.label) = (folderId, space, label)
      (self.path, self.access) = (path, access)
    }
  }

  /// What one bot may do without asking.
  public struct Grant: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    /// False when it has ended or its signature no longer holds. It then gives nobody anything.
    public let counts: Bool
    /// Nil when it is of a talk that stays on another device, or of a kind that nobody here knows.
    public let body: GrantBody?
    /// Its folder was taken back or shared again since, so the permission stopped.
    public let folder: ClosedFolder?
    /// How often it was used.
    public let uses: Int?
    /// `in_force`, or `suspended` when only a new signature brings it back.
    public let state: String?

    public struct ClosedFolder: Codable, Equatable, Sendable {
      public let label: String
      /// The folder in the same place that bots may use now.
      public let now: FolderId?

      public init(label: String, now: FolderId?) { (self.label, self.now) = (label, now) }
    }

    public init(
      id: String, counts: Bool, body: GrantBody?, folder: ClosedFolder? = nil, uses: Int? = nil,
      state: String? = nil
    ) {
      (self.id, self.counts, self.body, self.folder) = (id, counts, body, folder)
      (self.uses, self.state) = (uses, state)
    }

    public init(from decoder: any Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      id = try fields.decode(String.self, forKey: .id)
      counts = try fields.decode(Bool.self, forKey: .counts)
      body = try? fields.decodeIfPresent(GrantBody.self, forKey: .body)
      folder = try? fields.decodeIfPresent(ClosedFolder.self, forKey: .folder)
      uses = try? fields.decodeIfPresent(Int.self, forKey: .uses)
      state = try? fields.decodeIfPresent(String.self, forKey: .state)
    }
  }

  public let items: [Item]
  public let pending: [Change]
  public let fullAccess: FullAccess?
  public let folders: [Folder]?
  public let grants: [Grant]?
  public let denials: [Denial]?
  /// Whether the Mac itself may approve, beside the other devices.
  public let hostApproval: Bool?

  public init(
    items: [Item], pending: [Change] = [], fullAccess: FullAccess? = nil, folders: [Folder]? = nil,
    grants: [Grant]? = nil, denials: [Denial]? = nil, hostApproval: Bool? = nil
  ) {
    (self.items, self.pending, self.fullAccess) = (items, pending, fullAccess)
    (self.folders, self.grants) = (folders, grants)
    (self.denials, self.hostApproval) = (denials, hostApproval)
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
