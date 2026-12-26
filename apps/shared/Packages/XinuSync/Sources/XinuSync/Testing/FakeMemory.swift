#if DEBUG
  import Foundation
  import XinuProtocol

  /// One thing that the invented bots know.
  public struct FakeFact: Encodable, Sendable {
    public var ref: String
    public var kind = "fact"
    public var subject = "owner"
    public var predicate: String
    public var value: String
    public var reason: String?
    public var due: String?
    public var since: Millis
    public var origin = Origin.owner
    public var source = "msg_1"
    public var scope: String
    public var knownTo: [Slug]?
    public var sensitive = false
    public var unsure = false
    public var closed: Bool?
    public var until: Millis?
    public var forgotten: Bool?
    public var tombstoneId: TombstoneId?
    var space: Slug

    private enum CodingKeys: String, CodingKey {
      case ref, kind, subject, predicate, value, reason, due, since, origin, source, scope, knownTo
      case sensitive, unsure, closed, until, forgotten, tombstoneId
    }

    public init(
      _ ref: String, _ predicate: String, _ value: String, since: Millis,
      in space: Slug = "personal"
    ) {
      (self.ref, self.predicate, self.value) = (ref, predicate, value)
      (self.since, self.space) = (since, space)
      scope = "space:\(space)"
    }
  }

  /// "What it knows about you", as `daemon/src/gateway/routes/memory.ts` answers it. It reads no sentence.
  extension FakeDaemon {
    static let factsOnAPage = 50

    private struct Page: Encodable {
      let items: [FakeFact]
      let next: String?
    }
    private struct Found: Encodable {
      let known: [FakeFact]
      let said: [String]
    }

    func remembered(_ query: (String) -> String?) throws -> Data {
      guard let space = query("space") else { throw refusal(.invalidArgument) }
      let bot = query("bot")
      let all = facts.filter { fact in
        fact.space == space && (bot.map { fact.knownTo?.contains($0) ?? true } ?? true)
      }
      if let words = query("q"), !words.isEmpty {
        let known = all.filter {
          "\($0.subject) \($0.predicate) \($0.value)".localizedCaseInsensitiveContains(words)
        }
        return try json(Found(known: known, said: []))
      }
      let start = query("before").flatMap(Int.init) ?? 0
      let rest = all.dropFirst(start)
      let isMore = rest.count > Self.factsOnAPage
      return try json(
        Page(
          items: Array(rest.prefix(Self.factsOnAPage)),
          next: isMore ? "\(start + Self.factsOnAPage)" : nil))
    }

    /// Nil for a route that is not one of these.
    func change(memory act: String, _ fields: JSONObject) throws -> Data? {
      switch act {
      case "forget":
        if case .string(let undo)? = fields["undo"] {
          let isIt = { (fact: FakeFact) in fact.tombstoneId == undo }
          try edit(isIt) { ($0.forgotten, $0.tombstoneId) = (nil, nil) }
          return try json(TombstoneAnswer(tombstoneId: undo))
        }
        let tombstone = id("tmb")
        try edit(named(in: fields)) { ($0.forgotten, $0.tombstoneId) = (true, tombstone) }
        return try json(TombstoneAnswer(tombstoneId: tombstone))
      case "audience":
        if case .string(let undo)? = fields["undo"] {
          guard let before = audiences.removeValue(forKey: undo) else { throw refusal(.notFound) }
          let isIt = { (fact: FakeFact) in before.keys.contains(fact.ref) }
          try edit(isIt) { $0.knownTo = before[$0.ref] ?? nil }
          return try json(AudienceAnswer(auditId: undo))
        }
        let bot: Slug? = if case .string(let slug)? = fields["bot"] { slug } else { nil }
        guard fields["to"] == .string("all") || bot != nil else { throw refusal(.invalidArgument) }
        let audit = id("aud")
        audiences[audit] = Dictionary(
          uniqueKeysWithValues: facts.filter(try named(in: fields)).map { ($0.ref, $0.knownTo) })
        try edit(named(in: fields)) {
          $0.knownTo = fields["to"] == .string("all") ? nil : bot.map { [$0] }
        }
        return try json(AudienceAnswer(auditId: audit))
      case "facts":
        guard case .string(let text)? = fields["text"], case .string(let bot)? = fields["bot"],
          case .string(let space)? = fields["space"]
        else { throw refusal(.invalidArgument) }
        if let there = facts.first(where: { $0.value == text }) {
          return try json(["status": "duplicate", "id": there.ref])
        }
        var fact = FakeFact(id("fct"), "said", text, since: now().millis, in: space)
        if fields["to"] == .string("bot") { fact.knownTo = [bot] }
        facts.insert(fact, at: 0)
        return try json(["status": "applied", "id": fact.ref])
      default: return nil
      }
    }

    private func named(in fields: JSONObject) throws -> (FakeFact) -> Bool {
      guard case .array(let refs)? = fields["refs"], !refs.isEmpty else {
        throw refusal(.invalidArgument)
      }
      return { refs.contains(.string($0.ref)) }
    }

    private func edit(_ isMeant: (FakeFact) -> Bool, _ change: (inout FakeFact) -> Void) throws {
      let places = facts.indices.filter { isMeant(facts[$0]) }
      guard !places.isEmpty else { throw refusal(.notFound) }
      for place in places { change(&facts[place]) }
    }
  }
#endif
