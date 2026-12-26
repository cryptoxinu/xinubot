import Foundation
import XinuProtocol
import XinuStore

/// A path with its query, as the daemon reads it.
public enum ReadPath {
  /// A field without a value is left out.
  public static func path(_ path: String, _ query: KeyValuePairs<String, String?>) -> String {
    var parts = URLComponents()
    parts.path = path
    let items = query.compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) }
    }
    if !items.isEmpty { parts.queryItems = items }
    // A plus sign in a query is read as a space.
    parts.percentEncodedQuery = parts.percentEncodedQuery?.replacing("+", with: "%2B")
    return parts.string ?? path
  }
}

/// One thing that is known, as `GET /memory/search` gives it: also one that is over, or forgotten and still to be
/// brought back.
public struct KnownThing: Decodable, Sendable, Equatable, Identifiable {
  public let ref: String
  /// `fact`, `decision`, `promise` or `preference`.
  public let kind: String
  /// "owner" for the owner.
  public let subject: String
  /// In words: "allergic to". "said" for a sentence that is kept as it was written.
  public let predicate: String
  public let value: String
  public let reason: String?
  /// The day a promise is for.
  public let due: String?
  public let since: Millis
  public let origin: Origin
  /// The message, suggestion or change that it comes from.
  public let source: String
  /// "owner", "space:personal", "bot:poppy@personal" or "thread:thr_1".
  public let scope: String
  let knownTo: [Slug]?
  public let sensitive: Bool
  public let unsure: Bool
  public let closed: Bool?
  public let until: Millis?
  public let forgotten: Bool?
  public let tombstoneId: TombstoneId?
  public var id: String { ref }

  public var isOwners: Bool { subject == "owner" }
  public var isOver: Bool { closed == true }
  public var isForgotten: Bool { forgotten == true }

  /// Who may use it.
  public enum Reach: Sendable, Equatable {
    /// Every bot, in every space.
    case everywhere
    /// Every bot of its space, or only these. The one that the owner can change.
    case space(only: [Slug]?)
    case bot(Slug)
    case talk(ThreadId)
  }

  public var reach: Reach {
    let parts = scope.split(separator: ":", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { return .everywhere }
    return switch parts[0] {
    case "bot": .bot(parts[1].split(separator: "@").first.map(String.init) ?? parts[1])
    case "thread": .talk(parts[1])
    default: .space(only: knownTo)
    }
  }
}

/// Words of another part that belong to what is known, and the call that takes them back.
public struct KnownLine: Decodable, Sendable, Equatable, Identifiable {
  public struct Undo: Decodable, Sendable, Equatable {
    public let route: String
    public let body: JSONObject
  }
  public let id: String
  public let from: String
  public let text: String
  public let at: Millis
  public let undo: Undo
}

/// A part of a talk in which the words were found.
public struct SaidThing: Decodable, Sendable, Equatable, Identifiable {
  public let ref: String
  public let threadId: ThreadId
  public let bot: Slug
  public let title: String
  public let text: String
  public let at: Millis
  public var id: String { ref }
}

/// What is known, newest first, a page at a time.
public struct KnownPage: Decodable, Sendable {
  public let items: [KnownThing]
  /// On the first page only.
  public let lines: [KnownLine]?
  public let next: String?
}

public struct KnownFound: Decodable, Sendable, Equatable {
  public let known: [KnownThing]
  public let said: [SaidThing]
}

public enum KnownBy: Sendable, Equatable {
  case every
  case only(Slug)

  var fields: JSONObject {
    switch self {
    case .every: ["to": .string("all")]
    case .only(let bot): ["to": .string("bot"), "bot": .string(bot)]
    }
  }
}

/// What came of a sentence that the owner added by hand.
public enum AddedThing: String, Sendable {
  case applied, queued, duplicate
}

/// What the bots know. Nothing of it is kept on this device, and a change needs the Mac now.
extension Workspace {
  /// `bot`: what that one knows. Nil: all of the space.
  public func known(in space: Slug, by bot: Slug?, before: String? = nil) async throws -> KnownPage
  {
    try await load(
      ReadPath.path("/memory/search", ["space": space, "bot": bot, "before": before]))
  }

  public func find(_ words: String, in space: Slug, by bot: Slug?) async throws -> KnownFound {
    try await load(ReadPath.path("/memory/search", ["space": space, "bot": bot, "q": words]))
  }

  /// Gone for the bots at once. The answer names what brings it back.
  public func forget(_ refs: [String]) async throws -> TombstoneId {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /memory/forget",
        body: ["refs": .array(refs.map(JSONValue.string))]))
    guard let done: TombstoneAnswer = Lenient.decode(answer) else { throw DaemonError.unreadable }
    return done.tombstoneId
  }

  public func bringBack(_ forgotten: TombstoneId) async throws {
    try await now(
      Mutation(kind: .other, route: "POST /memory/forget", body: ["undo": .string(forgotten)]))
  }

  /// The answer names what takes it back.
  public func show(_ refs: [String], to whom: KnownBy) async throws -> String {
    let body = whom.fields.merging(["refs": .array(refs.map(JSONValue.string))]) { $1 }
    let answer = try await now(
      Mutation(kind: .other, route: "POST /memory/audience", body: body))
    guard let done: AudienceAnswer = Lenient.decode(answer) else { throw DaemonError.unreadable }
    return done.auditId
  }

  /// Whoever knew it before knows it again.
  public func undoShow(_ change: String) async throws {
    try await now(
      Mutation(kind: .other, route: "POST /memory/audience", body: ["undo": .string(change)]))
  }

  /// Read as the owner's own words. Without `whom` the daemon decides who knows it.
  public func add(
    _ words: String, in space: Slug, for bot: Slug, knownBy whom: KnownBy? = nil
  ) async throws -> AddedThing {
    var body: JSONObject = [
      "space": .string(space), "bot": .string(bot), "text": .string(words),
    ]
    switch whom {
    case .every: body["to"] = .string("all")
    case .only: body["to"] = .string("bot")
    case nil: break
    }
    let answer = try await now(Mutation(kind: .other, route: "POST /memory/facts", body: body))
    guard case .object(let said) = answer, case .string(let status)? = said["status"],
      let done = AddedThing(rawValue: status)
    else { throw DaemonError.unreadable }
    return done
  }

  /// Takes back a line of another part, by the call that the daemon gave with it.
  public func undo(_ line: KnownLine) async throws {
    try await now(Mutation(kind: .other, route: line.undo.route, body: line.undo.body))
  }
}
