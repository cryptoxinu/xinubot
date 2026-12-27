#if DEBUG
  import Foundation
  import XinuProtocol

  /// Whom the invented bots know. It joins and splits by the rules of `daemon/src/memory/people.ts`, without its address
  /// books.
  public struct FakePeople: Sendable {
    public struct Handle: Codable, Hashable, Sendable {
      public let kind: String
      public let value: String

      public init(_ value: String) {
        self.value = value
        kind = value.contains("@") ? "email" : "phone"
      }
    }

    /// With the names of the route.
    public struct Person: Codable, Sendable {
      public let entityId: EntityId
      public var kind = "person"
      public var name: String
      public var audience: Slug?
      public var audienceConfirmed: Bool
      public var voicePin: Slug?
      public var handles: [Handle]

      public init(
        _ entityId: EntityId, _ name: String, _ handles: [String], audience: Slug? = nil,
        isConfirmed: Bool = false, voicePin: Slug? = nil
      ) {
        (self.entityId, self.name, self.handles) = (entityId, name, handles.map(Handle.init))
        (self.audience, audienceConfirmed, self.voicePin) = (audience, isConfirmed, voicePin)
      }
    }

    /// As they were when two of them became one.
    private struct Join {
      let into: Person
      let from: Person
    }

    /// By space.
    public var persons: [Slug: [Person]] = [:]
    private var joins: [Join] = []
    private var count = 0

    fileprivate func found(in space: Slug, _ words: String) -> [Person] {
      let all = persons[space] ?? []
      if words.hasPrefix("ent_") {
        let id = standsFor(words)
        return all.filter { $0.entityId == id }
      }
      return all.filter { person in
        words.isEmpty || person.name.localizedStandardContains(words)
          || person.handles.contains { $0.value == words }
      }
      .sorted { $0.name < $1.name }
    }

    private func standsFor(_ id: EntityId) -> EntityId {
      joins.last { $0.from.entityId == id }.map { standsFor($0.into.entityId) } ?? id
    }

    private func place(of id: EntityId) -> (space: Slug, index: Int)? {
      for (space, all) in persons {
        if let index = all.firstIndex(where: { $0.entityId == id }) { return (space, index) }
      }
      return nil
    }

    /// Nil: there is no such person in this space.
    fileprivate mutating func join(_ id: EntityId, _ other: EntityId) -> Person? {
      guard let place = place(of: id), let theirs = self.place(of: other),
        place.space == theirs.space, let into = persons[place.space]?[place.index],
        let from = persons[theirs.space]?[theirs.index]
      else { return nil }
      let said = [into, from].compactMap { $0.audienceConfirmed ? $0.audience : nil }
      let pins = [into, from].compactMap(\.voicePin)
      let isDivided = Set(said).count > 1 || Set(pins).count > 1
      var now = into
      if into.name.contains("@") { now.name = from.name }
      now.handles += from.handles.filter { !into.handles.contains($0) }
      now.audience = isDivided ? nil : said.first ?? into.audience ?? from.audience
      now.audienceConfirmed = !isDivided && !said.isEmpty
      now.voicePin = isDivided ? nil : pins.first
      persons[place.space]?[place.index] = now
      persons[place.space]?.removeAll { $0.entityId == other }
      joins.append(Join(into: into, from: from))
      return now
    }

    /// The person that came out of it. Nil: these are none of the addresses, or all of them.
    fileprivate mutating func split(_ id: EntityId, _ values: [String]) -> Person? {
      guard let place = place(of: id), var now = persons[place.space]?[place.index] else {
        return nil
      }
      let theirs = now.handles.filter { values.contains($0.value) }
      guard !theirs.isEmpty, theirs.count == values.count, theirs.count < now.handles.count else {
        return nil
      }
      now.handles.removeAll { theirs.contains($0) }
      var other: Person
      if let index = joins.firstIndex(where: {
        $0.into.entityId == id && Set($0.from.handles) == Set(theirs)
      }) {
        let was = joins.remove(at: index)
        other = was.from
        (now.audience, now.audienceConfirmed) = (was.into.audience, was.into.audienceConfirmed)
        now.voicePin = was.into.voicePin
      } else {
        count += 1
        other = Person("ent_new\(count)", now.name, [])
        other.handles = theirs
      }
      persons[place.space]?[place.index] = now
      persons[place.space]?.append(other)
      return other
    }

    fileprivate mutating func pin(_ id: EntityId, _ voice: Slug?) -> Person? {
      guard let place = place(of: id) else { return nil }
      persons[place.space]?[place.index].voicePin = voice
      return persons[place.space]?[place.index]
    }
  }

  extension FakeDaemon {
    private struct People: Encodable {
      let people: [FakePeople.Person]
      let others: [JSONObject]
    }

    func knownPeople(_ query: (String) -> String?) throws -> Data {
      guard let space = query("space") else { throw refusal(.invalidArgument) }
      return try json(People(people: people.found(in: space, query("q") ?? ""), others: []))
    }

    /// What only the owner says of somebody.
    func change(person id: EntityId, _ act: String, _ fields: JSONObject) throws -> Data {
      switch (act, fields["from"], fields["handles"], fields["voice"]) {
      case ("merge", .string(let other)?, _, _):
        guard other != id else { throw refusal(.invalidArgument) }
        guard let now = people.join(id, other) else { throw refusal(.notFound) }
        return try json(now)
      case ("split", _, .array(let handles)?, _):
        let values = handles.compactMap { if case .string(let value) = $0 { value } else { nil } }
        guard let other = people.split(id, values) else { throw refusal(.invalidArgument) }
        return try json(other)
      case ("voice", _, _, let voice?):
        let slug: Slug? = if case .string(let slug) = voice { slug } else { nil }
        guard let now = people.pin(id, slug) else { throw refusal(.notFound) }
        return try json(now)
      default: throw refusal(.invalidArgument)
      }
    }
  }
#endif
