import Foundation
import XinuProtocol
import XinuStore

/// What `GET /usage` answers: money in millionths, days in the zone of the owner.
public struct Usage: Decodable, Sendable, Equatable {
  public struct Day: Decodable, Sendable, Equatable {
    public let day: String
    public let costMicro: Int
  }
  public struct OfBot: Decodable, Sendable, Equatable {
    public let bot: Slug
    public let costMicro: Int
  }
  public struct OfAutomation: Decodable, Sendable, Equatable {
    public let bot: Slug
    public let automation: Slug
    public let costMicro: Int
  }
  public struct OfProvider: Decodable, Sendable, Equatable {
    public let provider: String
    public let costMicro: Int
  }
  public struct Limit: Decodable, Sendable, Equatable {
    public let limit: String
    public let scope: String?
    public let spentMicro: Int
    public let heldMicro: Int
    public let ceilingMicro: Int
    public let leftMicro: Int
    /// The day on which it is reached at the pace of this week.
    public let reachedOn: String?

    /// How `POST /limits/raise` names it.
    public var key: String { scope.map { "\(limit):\($0)" } ?? limit }
  }
  public struct Credit: Decodable, Sendable, Equatable {
    public let provider: String
    public let loadedMicro: Int
    public let leftMicro: Int
  }
  public struct Asked: Decodable, Sendable, Equatable {
    public let ruleId: String
    public let count: Int
    public let bot: Slug
    public let words: String
  }
  public struct Assumed: Decodable, Sendable, Equatable {
    public let count: Int
    public let wouldCostMicro: Int
  }

  public let zone: String
  /// Oldest first.
  public let byDay: [Day]
  public let byBot: [OfBot]
  public let byAutomation: [OfAutomation]
  public let byProvider: [OfProvider]
  public let limits: [Limit]
  public let credits: [Credit]
  public let assumedFree: Assumed?
  public let possibleOverrunMicro: Int
  public let askedMost: Asked?
}

/// What `GET /models/usage` answers: each sign-in, and what is left of it as far as its provider says so.
public struct SignIns: Decodable, Sendable, Equatable {
  public struct Used: Decodable, Sendable, Equatable {
    public let requests: Int
    public let tokens: Int
    public let costMicro: Int
  }
  public struct Counted: Decodable, Sendable, Equatable {
    public let left: Int
    public let of: Int?
    public let resetsAt: Millis?
  }
  public struct Left: Sendable, Equatable {
    public var tokens: Counted?
    public var requests: Counted?
    public var creditMicro: Counted?
    public var sharedCreditMicro: Counted?
  }
  public struct SignIn: Decodable, Sendable, Equatable {
    public let provider: String
    public let profile: String
    public let label: String
    public let paidBy: String
    public let state: String
    public let freeAt: Millis?
    /// Nil when nobody says how much is left.
    public let left: Left?
    public let today: Used
    public let month: Used

    private enum Key: String, CodingKey {
      case provider, profile, label, paidBy, state, freeAt, left, today, month
    }
    private enum LeftKey: String, CodingKey {
      case tokens, requests, creditMicro, sharedCreditMicro
    }

    public init(from decoder: any Decoder) throws {
      let fields = try decoder.container(keyedBy: Key.self)
      provider = try fields.decode(String.self, forKey: .provider)
      profile = try fields.decode(String.self, forKey: .profile)
      label = try fields.decode(String.self, forKey: .label)
      paidBy = try fields.decode(String.self, forKey: .paidBy)
      state = try fields.decode(String.self, forKey: .state)
      freeAt = try fields.decodeIfPresent(Millis.self, forKey: .freeAt)
      today = try fields.decode(Used.self, forKey: .today)
      month = try fields.decode(Used.self, forKey: .month)
      // The word "unknown" stands in its place when nothing is known.
      guard let known = try? fields.nestedContainer(keyedBy: LeftKey.self, forKey: .left) else {
        left = nil
        return
      }
      left = Left(
        tokens: try known.decodeIfPresent(Counted.self, forKey: .tokens),
        requests: try known.decodeIfPresent(Counted.self, forKey: .requests),
        creditMicro: try known.decodeIfPresent(Counted.self, forKey: .creditMicro),
        sharedCreditMicro: try known.decodeIfPresent(Counted.self, forKey: .sharedCreditMicro))
    }
  }
  public let profiles: [SignIn]
}

/// What `GET /prices` answers, as far as a screen needs it.
public struct Prices: Decodable, Sendable, Equatable {
  /// A model that nobody has given a price, so nothing may ask it.
  public struct Missing: Decodable, Sendable, Hashable {
    public let provider: String
    public let model: String
  }
  public let missing: [Missing]
}

/// The changes of the rules that wait for a signature, from `GET /policy`.
public struct WaitingChanges: Decodable, Sendable, Equatable {
  public struct Folder: Decodable, Sendable, Equatable {
    public let folderId: String
    public let path: String
    public let label: String?
    public let access: String
    public let space: Slug
    /// Who else may have it, as the Mac found it: `own`, `copied`, `shared` or `unknown`.
    public let place: String?
    /// The service that copies it. It is signed with the folder.
    public let copiedBy: String?
  }
  public struct Change: Decodable, Sendable, Equatable, Identifiable {
    public let pendingId: String
    /// Exactly what is signed: the signature holds for its digest.
    public let diff: String
    public let diffDigest: String
    public let createdAt: Millis
    /// Somebody changed a file of the rules on the Mac, past the app.
    public let fromDisk: Bool
    public let policyVersion: Int?
    /// The same in plain sentences, for the list.
    public let words: [String]?
    public let folder: Folder?
    public let automations: [AutomationRef]?
    /// A permission is signed on its own sheet.
    public let grant: JSONValue?
    /// What the owner asked the permission to cover besides.
    public let switches: Switches?
    public var id: String { pendingId }

    /// The permission as it would be signed.
    public var permission: GrantBody? {
      guard var body: GrantBody = grant.flatMap(Lenient.decode) else { return nil }
      body.coversTainted = switches?.tainted == true
      body.coversDisclosure = switches?.disclosure == true
      return body
    }
  }
  public struct Switches: Decodable, Sendable, Equatable {
    public let tainted: Bool
    public let disclosure: Bool
  }
  public let policyVersion: Int
  public let pending: [Change]
}

extension Workspace {
  /// What a screen shows of the daemon, read when it is looked at and kept nowhere.
  public func load<A: Decodable & Sendable>(_ path: String, as type: A.Type = A.self) async throws
    -> A
  {
    let data = try await engine.read(path)
    guard let answer = try? JSONDecoder().decode(A.self, from: data) else {
      throw DaemonError.unreadable
    }
    return answer
  }

  /// Something that the owner does now, whose answer the screen goes on with.
  public func now<A: Decodable & Sendable>(_ mutation: Mutation, reading type: A.Type) async throws
    -> A
  {
    let data = try await engine.now(mutation)
    guard let answer = try? JSONDecoder().decode(A.self, from: data) else {
      throw DaemonError.unreadable
    }
    return answer
  }
}

/// What `GET /models` answers: the models that a key opens, and an entry for each space that the owner may sign.
public struct ModelOffer: Decodable, Sendable {
  public struct Model: Decodable, Sendable { public let model: String }
  public struct Suggestion: Decodable, Sendable {
    public let space: Slug
    public let entry: JSONObject
  }
  public let models: [Model]
  public let suggested: [Suggestion]
}

/// What `GET /models/choice` answers, as far as a sentence needs it.
public struct ModelChoice: Decodable, Sendable {
  public struct Resolved: Decodable, Sendable {
    /// One sentence, which begins with the name of the model.
    public let why: String
  }
  public let resolved: Resolved
}
