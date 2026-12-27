import Foundation
import XinuProtocol
import XinuStore

/// One bot as `GET /bots/{slug}` answers for it, as far as its page needs it.
public struct BotDetail: Decodable, Sendable, Equatable {
  public struct Rights: Decodable, Sendable, Equatable {
    public let spaces: [Slug]
    public let primary: Bool
    /// `read_only`, `ask` or `run_everything`.
    public let mode: String
    /// The tools that may change something outside. Nil: any, and it asks for each.
    public let allow: [String]?
    /// Bots whose notes it may read.
    public let peers: [Slug]
  }
  /// What would be without a bot when this one is removed.
  public struct Counts: Decodable, Sendable, Equatable {
    public let facts: Int
    public let automations: Int
    public let threads: Int

    public init(facts: Int, automations: Int, threads: Int) {
      (self.facts, self.automations, self.threads) = (facts, automations, threads)
    }
  }
  public let bot: BotRecord
  public let role: String
  public let rights: Rights
  public let counts: Counts
}

/// What `GET /models/choice` answers, as far as a page says it.
public struct ModelChoice: Decodable, Sendable, Equatable {
  public struct Resolved: Decodable, Sendable, Equatable {
    /// One sentence, which begins with the name of the model.
    public let why: String
  }
  /// A better model than the one that answers now, and what a day of the bot's talks would cost more with it.
  public struct Stronger: Decodable, Sendable, Equatable {
    public let provider: String
    public let model: String
    public let profile: String?
    public let extraDayMicro: Int
  }
  public let resolved: Resolved
  public let stronger: Stronger?
  /// Something was chosen exactly here, and not for a wider place.
  public let isOwn: Bool

  private enum Key: CodingKey { case current, resolved, stronger }

  public init(from decoder: any Decoder) throws {
    let fields = try decoder.container(keyedBy: Key.self)
    resolved = try fields.decode(Resolved.self, forKey: .resolved)
    stronger = try? fields.decodeIfPresent(Stronger.self, forKey: .stronger)
    isOwn = try fields.contains(.current) && !fields.decodeNil(forKey: .current)
  }
}

extension Workspace {
  public func bot(_ bot: Slug) async throws -> BotDetail { try await load("/bots/\(bot)") }

  /// The model that a bot talks with.
  public func model(of bot: Slug) async throws -> ModelChoice {
    try await load(ReadPath.path("/models/choice", ["role": "talk", "scope": "bot", "id": bot]))
  }

  /// What was chosen for wider places still follows when it is out. Nil: the bot does as all others.
  public func choose(_ model: ModelChoice.Stronger?, for bot: Slug) async throws {
    var body: JSONObject = [
      "role": .string("talk"), "scope": .string("bot"), "id": .string(bot),
    ]
    if let model {
      var ref: JSONObject = [
        "provider": .string(model.provider), "model": .string(model.model),
      ]
      ref["profile"] = model.profile.map(JSONValue.string)
      body["choice"] = .object(["refs": .array([.object(ref)]), "mode": .string("fixed")])
    }
    try await now(Mutation(kind: .other, route: "POST /models/choice", body: body))
  }

  /// It leaves the list and its automations stop. What it knows stays, and it can be brought back.
  public func archive(_ bot: Slug, _ archived: Bool) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /bots/\(bot)/archive", body: ["archived": .bool(archived)]))
  }

  /// `keepKnowledge`: what it knew goes to the other bots of its spaces.
  public func remove(_ bot: Slug, keepKnowledge: Bool) async throws -> BotRemoveAnswer {
    let answer = try await now(
      Mutation(
        kind: .other, route: "DELETE /bots/\(bot)",
        body: ["keepKnowledge": .bool(keepKnowledge)]))
    guard let gone: BotRemoveAnswer = Lenient.decode(answer) else {
      throw DaemonError.unreadable
    }
    return gone
  }
}
