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
      /// Only in what is sent.
      fileprivate(set) public var state: String?
      public var nameFrom: EntityNameSource?
      fileprivate(set) var joined: EntityJoined?
      /// Those joined to them who have no address any more.
      public var withoutAddress: [EntityBare]?

      public init(
        _ entityId: EntityId, _ name: String, _ handles: [String],
        nameFrom: EntityNameSource? = nil, audience: Slug? = nil, isConfirmed: Bool = false,
        voicePin: Slug? = nil
      ) {
        self.nameFrom = nameFrom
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
    public var others: [Slug: [EntityOther]] = [:]
    /// False: a daemon of before, which refuses a query with a word that it does not know.
    public var knowsInto = true
    private var joins: [Join] = []
    private var count = 0

    /// Whose word on a name counts more.
    private static let ranks: [EntityNameSource?] = [.message, nil, .bot, .addressBook, .owner]

    /// As `nameOfBoth` of `daemon/src/memory/people-names.ts`.
    private static func names(_ into: Person, _ from: Person) -> EntityJoined {
      if isAddress(into) { return EntityJoined(name: from.name, because: .address) }
      if isAddress(from) { return EntityJoined(name: into.name, because: .address) }
      if into.nameFrom == .owner, from.nameFrom == .owner, into.name != from.name {
        return EntityJoined(name: into.name, because: .bothGiven)
      }
      let rank = { (person: Person) in Self.ranks.firstIndex(of: person.nameFrom) ?? 1 }
      let isTheirs = rank(from) > rank(into)
      return EntityJoined(
        name: isTheirs ? from.name : into.name,
        because: rank(from) == rank(into) ? .first : .source)
    }

    private static func isAddress(_ person: Person) -> Bool {
      person.handles.contains { $0.value == person.name }
        || person.nameFrom != .owner && person.name.contains("@")
    }

    /// The owner has to say which of their two names stands.
    fileprivate func asksForName(_ id: EntityId, _ other: EntityId) -> Bool {
      let two = present([id, other])
      return two.count == 2 && Self.names(two[0], two[1]).because == .bothGiven
    }

    /// `into`: each of the others says which name stands if the two are one.
    fileprivate func asked(in space: Slug, _ words: String, into: EntityId?) -> [Person] {
      let first = into.map(standsFor).flatMap { id in
        persons[space]?.first { $0.entityId == id }
      }
      return found(in: space, words).map(shown).map { person in
        guard let first, first.entityId != person.entityId else { return person }
        var person = person
        person.joined = Self.names(first, person)
        return person
      }
    }

    private func found(in space: Slug, _ words: String) -> [Person] {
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

    /// With the text that is another one as soon as anything of them changes.
    fileprivate func shown(_ person: Person) -> Person {
      var shown = person
      let said = [person.audience ?? "", "\(person.audienceConfirmed)", person.voicePin ?? ""]
      let theirs = joins.filter { $0.into.entityId == person.entityId }.map(\.from.entityId)
      shown.state = ([person.name] + said + person.handles.map(\.value) + theirs).joined(
        separator: "|")
      return shown
    }

    /// Whom these ids stand for now, each of them once.
    fileprivate func present(_ ids: [EntityId]) -> [Person] {
      var known: Set<EntityId> = []
      return ids.map(standsFor).filter { known.insert($0).inserted }
        .compactMap { place(of: $0) }.compactMap { persons[$0.space]?[$0.index] }.map(shown)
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
    fileprivate mutating func join(
      _ id: EntityId, _ other: EntityId, keepsTheirs: Bool
    ) -> Person? {
      guard let place = place(of: id), let theirs = self.place(of: other),
        place.space == theirs.space, let into = persons[place.space]?[place.index],
        let from = persons[theirs.space]?[theirs.index]
      else { return nil }
      let said = [into, from].compactMap { $0.audienceConfirmed ? $0.audience : nil }
      let pins = [into, from].compactMap(\.voicePin)
      let isDivided = Set(said).count > 1 || Set(pins).count > 1
      var now = into
      let names = Self.names(into, from)
      now.name = names.because == .bothGiven && keepsTheirs ? from.name : names.name
      if now.name == from.name, now.name != into.name { now.nameFrom = from.nameFrom }
      now.handles += from.handles.filter { !into.handles.contains($0) }
      now.audience = isDivided ? nil : said.first ?? into.audience ?? from.audience
      now.audienceConfirmed = !isDivided && !said.isEmpty
      now.voicePin = isDivided ? nil : pins.first
      persons[place.space]?[place.index] = now
      persons[place.space]?.removeAll { $0.entityId == other }
      joins.append(Join(into: into, from: from))
      return now
    }

    /// What a split makes of somebody.
    fileprivate struct Halves {
      /// Keeps the id.
      var stays: Person
      var goes: Person
      /// The join that is taken back. Nil: `goes` is somebody new.
      var join: Int?
      /// The owner picked the addresses of the one who stays.
      var isTurned = false
    }

    /// Nil: these are none of the addresses, or all of them.
    fileprivate func halves(_ id: EntityId, _ values: [String]) -> Halves? {
      guard let place = place(of: id), let now = persons[place.space]?[place.index] else {
        return nil
      }
      if let bare = now.withoutAddress?.first(where: { [$0.entityId] == values }) {
        var stays = now
        stays.withoutAddress = now.withoutAddress.flatMap { all in
          all.count > 1 ? all.filter { $0 != bare } : nil
        }
        return Halves(stays: stays, goes: Person(bare.entityId, bare.name, []))
      }
      let picked = now.handles.filter { values.contains($0.value) }
      let rest = now.handles.filter { !values.contains($0.value) }
      guard !picked.isEmpty, picked.count == values.count, !rest.isEmpty else { return nil }
      for (index, was) in joins.enumerated().reversed() where was.into.entityId == id {
        let theirs = Set(was.from.handles).subtracting(was.into.handles)
        let isTurned = theirs.isSubset(of: rest) && Set(was.into.handles).isSubset(of: picked)
        guard !theirs.isEmpty, isTurned || theirs.isSubset(of: picked) else { continue }
        var halves = Halves(stays: was.into, goes: was.from, join: index, isTurned: isTurned)
        halves.stays.handles = isTurned ? picked : rest
        halves.goes.handles = isTurned ? rest : picked
        return halves
      }
      var halves = Halves(
        stays: now, goes: Person("ent_new\(count + 1)", now.name, [], nameFrom: now.nameFrom))
      (halves.stays.handles, halves.goes.handles) = (rest, picked)
      return halves
    }

    /// The other one of the two, who is not of this id.
    fileprivate mutating func split(_ id: EntityId, _ values: [String]) -> Person? {
      guard let place = place(of: id), let halves = halves(id, values) else { return nil }
      if let join = halves.join { joins.remove(at: join) } else { count += 1 }
      persons[place.space]?[place.index] = halves.stays
      persons[place.space]?.append(halves.goes)
      return halves.goes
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
      let others: [EntityOther]
    }

    func knownPeople(_ query: (String) -> String?) throws -> Data {
      guard let space = query("space") else { throw refusal(.invalidArgument) }
      if !people.knowsInto, query("into") != nil { throw refusal(.invalidArgument) }
      let words = query("q") ?? ""
      return try json(
        People(
          people: people.asked(in: space, words, into: query("into")),
          others: (people.others[space] ?? []).filter {
            words.isEmpty || $0.name.localizedStandardContains(words)
          }))
    }

    /// What a split of these addresses would make. `list`: their texts, as JSON.
    func split(wouldMake id: EntityId, _ list: String) throws -> Data {
      guard !people.present([id]).isEmpty else { throw refusal(.notFound) }
      guard let values = try? JSONDecoder().decode([String].self, from: Data(list.utf8)),
        let halves = people.halves(id, values)
      else { throw refusal(.invalidArgument) }
      let stays = part(halves.stays, isNew: false)
      let goes = part(halves.goes, isNew: halves.join == nil && !halves.goes.handles.isEmpty)
      return try json(
        halves.isTurned
          ? EntityParts(picked: stays, rest: goes) : EntityParts(picked: goes, rest: stays))
    }

    private func part(_ person: FakePeople.Person, isNew: Bool) -> EntityPart {
      EntityPart(
        entityId: isNew ? nil : person.entityId, name: person.name,
        audience: person.audience.map(Nullable.value) ?? .null,
        audienceConfirmed: person.audienceConfirmed,
        voicePin: person.voicePin.map(Nullable.value) ?? .null,
        handles: person.handles.map { EntityHandle(kind: $0.kind, value: $0.value) })
    }

    /// Nothing is done with records that are others than the owner saw. An app of before names none.
    private func compare(_ ids: [EntityId], _ seen: JSONValue?) throws {
      guard let seen else { return }
      guard case .array(let all) = seen else { throw refusal(.invalidArgument) }
      let present = people.present(ids)
      let isAsSeen = ids.allSatisfy { id in
        guard let state = present.first(where: { $0.entityId == id })?.state else { return false }
        return all.contains(.object(["entityId": .string(id), "state": .string(state)]))
      }
      guard !isAsSeen else { return }
      throw refusal(.conflict, ["people": try value(present)])
    }

    /// What only the owner says of somebody.
    func change(person id: EntityId, _ act: String, _ fields: JSONObject) throws -> Data {
      switch (act, fields["from"], fields["handles"], fields["voice"]) {
      case ("merge", .string(let other)?, _, _):
        guard other != id else { throw refusal(.invalidArgument) }
        try compare([id, other], fields["seen"])
        if fields["seen"] != nil, fields["name"] == nil, people.asksForName(id, other) {
          throw refusal(.invalidArgument)
        }
        let keepsTheirs = fields["name"] == .string("from")
        guard let now = people.join(id, other, keepsTheirs: keepsTheirs) else {
          throw refusal(.notFound)
        }
        return try json(people.shown(now))
      case ("split", _, .array(let handles)?, _):
        let values = handles.compactMap { if case .string(let value) = $0 { value } else { nil } }
        try compare([id], fields["seen"])
        guard let other = people.split(id, values) else { throw refusal(.invalidArgument) }
        return try json(people.shown(other))
      case ("voice", _, _, let voice?):
        let slug: Slug? = if case .string(let slug) = voice { slug } else { nil }
        try compare([id], fields["seen"])
        guard let now = people.pin(id, slug) else { throw refusal(.notFound) }
        return try json(people.shown(now))
      default: throw refusal(.invalidArgument)
      }
    }
  }
#endif
