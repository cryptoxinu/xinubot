#if DEBUG
  import Foundation
  import XinuProtocol

  /// What the invented bots know. It keeps what `daemon/src/memory/sheet.ts` answers from, and reads no sentence.
  public struct FakeMemory: Sendable {
    /// One thing, with the names of the route.
    public struct Thing: Codable, Sendable {
      public let ref: String
      public var kind = "fact"
      public var subject = "owner"
      public var predicate: String
      public var value: String
      public var due: String?
      public var open: Bool?
      public var scope: String
      public var since: Millis
      public var origin = "owner"
      public var source: String
      public var knownTo: [Slug]?
      public var unsure = false
      public var closed: Bool?
      public var until: Millis?
      public var forgotten: Bool?
      public var tombstoneId: TombstoneId?
      public var vaultRef: String?
      public var threadId: ThreadId?

      public init(
        _ ref: String, _ predicate: String, _ value: String, since: Millis,
        scope: String = "space:personal", source: String = "msg_known"
      ) {
        (self.ref, self.predicate, self.value) = (ref, predicate, value)
        (self.since, self.scope, self.source) = (since, scope, source)
      }
    }

    /// The newest first.
    public var things: [Thing] = []
    public var lines: [JSONObject] = []
    public var said: [JSONObject] = []
    /// Conversations with an earlier assistant, each as the route gives one.
    public var earlier: [JSONObject] = []
    public var oldChats: JSONObject?
    /// The earlier assistants that came over, each as the route gives one.
    public var imports: [JSONObject] = []
    public var pageSize = 50
    private var before: [String: (ref: String, knownTo: [Slug]?)] = [:]
    private var count = 0

    private func isOf(_ thing: Thing, _ space: String, _ bot: Slug?) -> Bool {
      let isHere =
        thing.scope == "owner" || thing.scope == "space:\(space)"
        || thing.scope.hasSuffix("@\(space)")
      guard let bot else { return isHere }
      let isTheirs = !thing.scope.hasPrefix("bot:") || thing.scope == "bot:\(bot)@\(space)"
      return isHere && isTheirs && thing.knownTo?.contains(bot) != false
    }

    fileprivate struct Page: Encodable {
      var items: [Thing]?
      var lines: [JSONObject]?
      var next: String?
      var known: [Thing]?
      var said: [JSONObject]?
      var earlier: [JSONObject]?
      var oldChats: JSONObject?
      var imports: [JSONObject]?
    }

    fileprivate func page(_ query: (String) -> String?) -> Page {
      let bot = query("bot")
      let all = things.filter { isOf($0, query("space") ?? "", bot) }
      if let words = query("q") {
        let isMatch = { (text: String) in text.localizedStandardContains(words) }
        return Page(
          known: all.filter { isMatch("\($0.subject) \($0.predicate) \($0.value)") },
          said: said.filter {
            guard case .string(let text)? = $0["text"] else { return false }
            return isMatch(text) && (bot == nil || $0["bot"] == .string(bot ?? ""))
          },
          earlier: earlier.filter { isMatch(String(describing: $0)) })
      }
      let start = query("before").flatMap { ref in all.firstIndex { $0.ref == ref } } ?? 0
      let end = min(all.count, start + pageSize)
      return Page(
        items: Array(all[start..<end]), lines: start == 0 && !lines.isEmpty ? lines : nil,
        next: end < all.count ? all[end].ref : nil, oldChats: start == 0 ? oldChats : nil,
        imports: start == 0 && !imports.isEmpty ? imports : nil)
    }

    /// What a purge of these would take, as far as this knows them.
    fileprivate func going(_ refs: String) -> JSONObject {
      let named = Set(refs.split(separator: ",").map(String.init))
      let items: [JSONValue] = imports.compactMap { one in
        guard case .string(let ref)? = one["id"], named.contains(ref), let at = one["at"] else {
          return nil
        }
        return .object([
          "ref": .string(ref), "title": .string("Import"), "at": at,
          "preview": .string("Your earlier assistant"),
        ])
      }
      let none = JSONValue.array([])
      return [
        "items": .array(items), "places": none, "mayHold": none, "clearOnly": none,
        "notSearched": none, "notOpened": none,
      ]
    }

    /// Never that of a thing that was there before: those are counted from one.
    private mutating func id(_ prefix: String) -> String {
      count += 1
      return "\(prefix)_new\(count)"
    }

    /// A message takes along what was kept from it.
    mutating func forget(_ refs: [String]) -> TombstoneId {
      let tombstone = id("tmb")
      for index in things.indices
      where refs.contains(things[index].ref) || refs.contains(things[index].source) {
        (things[index].forgotten, things[index].tombstoneId) = (true, tombstone)
      }
      return tombstone
    }

    mutating func bringBack(_ tombstone: TombstoneId) {
      for index in things.indices where things[index].tombstoneId == tombstone {
        (things[index].forgotten, things[index].tombstoneId) = (nil, nil)
      }
    }

    /// Nil: there is nothing in force to change.
    mutating func share(_ ref: String, _ bots: [Slug]?) -> String? {
      guard let index = things.firstIndex(where: { $0.ref == ref && $0.closed != true }),
        things[index].scope.hasPrefix("space:")
      else { return nil }
      let audit = id("aud")
      before[audit] = (ref, things[index].knownTo)
      things[index].knownTo = bots
      return audit
    }

    mutating func undoShare(_ audit: String) -> Bool {
      guard let was = before.removeValue(forKey: audit),
        let index = things.firstIndex(where: { $0.ref == was.ref })
      else { return false }
      things[index].knownTo = was.knownTo
      return true
    }

    /// A sentence that the owner wrote by hand. The same one is kept once.
    mutating func add(
      _ text: String, in space: Slug, knownTo: [Slug]?, at: Millis, source: String
    ) -> AddFactAnswer {
      if let there = things.first(where: { $0.value == text && $0.closed != true }) {
        return AddFactAnswer(status: .duplicate, id: there.ref)
      }
      var thing = Thing(id("fct"), "said", text, since: at, scope: "space:\(space)", source: source)
      thing.knownTo = knownTo
      things.insert(thing, at: 0)
      return AddFactAnswer(status: .applied, id: thing.ref)
    }

    mutating func correct(_ ref: String, _ value: String, at: Millis, source: String) -> String? {
      guard let index = things.firstIndex(where: { $0.ref == ref && $0.closed != true }),
        things[index].forgotten != true
      else { return nil }
      var now = Thing(
        id("fct"), things[index].predicate, value, since: at, scope: things[index].scope,
        source: source)
      (now.kind, now.subject) = (things[index].kind, things[index].subject)
      now.knownTo = things[index].knownTo
      (things[index].closed, things[index].until) = (true, at)
      things.insert(now, at: 0)
      return now.ref
    }
  }

  extension FakeDaemon {
    func known(_ query: (String) -> String?) throws -> Data {
      // What goes with a purge is asked for without a space, and the daemon answers it before it looks for one.
      if query("places") != nil { return try json(memory.going(query("refs") ?? "")) }
      guard query("space") != nil else { throw refusal(.invalidArgument) }
      if let chat = query("chat") {
        guard let talk = memory.earlier.first(where: { $0["ref"] == .string(chat) }) else {
          throw refusal(.notFound)
        }
        return try json(talk)
      }
      return try json(memory.page(query))
    }

    /// What the owner does on the page of what is known, and on a message.
    func remember(_ act: String, _ fields: JSONObject, _ op: String) throws -> Data {
      let words = { (name: String) -> String? in
        if case .string(let text)? = fields[name] { text } else { nil }
      }
      var refs: [String] = []
      if case .array(let all)? = fields["refs"] {
        refs = all.compactMap { if case .string(let ref) = $0 { ref } else { nil } }
      }
      switch act {
      case "forget":
        if let undo = words("undo") {
          memory.bringBack(undo)
          return try json(TombstoneAnswer(tombstoneId: undo))
        }
        guard !refs.isEmpty else { throw refusal(.invalidArgument) }
        let tombstone = memory.forget(refs)
        // Of a message its thread says so, as the undo has to stand where the owner is.
        if let message = messages.first(where: { refs == [$0.id] }) {
          sayForgotten(in: message.threadId)
        }
        return try json(TombstoneAnswer(tombstoneId: tombstone))
      case "audience":
        if let undo = words("undo") {
          guard memory.undoShare(undo) else { throw refusal(.notFound) }
          return try json(AudienceAnswer(auditId: undo))
        }
        let bots = words("to") == "all" ? nil : words("bot").map { [$0] }
        guard let ref = refs.first, let audit = memory.share(ref, bots) else {
          throw refusal(.notFound)
        }
        return try json(AudienceAnswer(auditId: audit))
      case "facts":
        guard let text = words("text"), !text.isEmpty else { throw refusal(.invalidArgument) }
        guard let ref = words("instead") else {
          guard let space = words("space"), let bot = words("bot") else {
            throw refusal(.invalidArgument)
          }
          return try json(
            memory.add(
              text, in: space, knownTo: words("to") == "bot" ? [bot] : nil, at: now().millis,
              source: "op:\(op)"))
        }
        guard let new = memory.correct(ref, text, at: now().millis, source: "op:\(op)") else {
          throw refusal(.notFound)
        }
        return try json(AddFactAnswer(status: .applied, id: new))
      default: throw refusal(.unsupported)
      }
    }

    private func sayForgotten(in thread: ThreadId) {
      let notice = NoticeCard(
        code: "memory_forgotten",
        text:
          "Forgotten. No bot finds this message again. Its words still stand in this thread.",
        actions: [.undo, .ack])
      add(
        card: CardRecord(
          id: id("crd"), threadId: thread, state: .open, createdBy: .engine,
          body: .notice(notice)))
    }
  }
#endif
