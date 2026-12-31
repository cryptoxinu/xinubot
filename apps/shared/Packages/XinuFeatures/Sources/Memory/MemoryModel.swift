import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the Mac knows, read while the page is there and kept nowhere on this device.
@MainActor @Observable
final class MemoryModel {
  struct Asked: Equatable, Sendable {
    /// Nil for all bots of the space.
    var bot: Slug?
    var space: Slug
    var words = ""

    fileprivate var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    fileprivate var isSearch: Bool { !search.isEmpty }

    fileprivate func path(before: String?, chat: String? = nil) -> String {
      var parts = URLComponents()
      parts.path = "/memory/search"
      parts.queryItems = [
        URLQueryItem(name: "space", value: space), bot.map { URLQueryItem(name: "bot", value: $0) },
        isSearch ? URLQueryItem(name: "q", value: search) : nil,
        before.map { URLQueryItem(name: "before", value: $0) },
        chat.map { URLQueryItem(name: "chat", value: $0) },
      ].compactMap(\.self)
      return (parts.string ?? parts.path).replacing("+", with: "%2B")
    }
  }

  var asked: Asked
  private(set) var things: [KnownThing] = []
  private(set) var lines: [KnownLine] = []
  private(set) var said: [SaidThere] = []
  /// What was said to an earlier assistant: the pieces that a search has found, and without one how many there are.
  private(set) var earlier: [EarlierTalk] = []
  private(set) var oldChats: EarlierTalks?
  /// The earlier assistants that came into this space, the newest first.
  private(set) var imports: [BroughtOver] = []
  private(set) var next: String?
  /// Why there is nothing to show.
  private(set) var problem: String?
  private(set) var isReadingMore = false
  /// The things whose bots were just changed here, with what takes that back.
  private(set) var changed: [String: String] = [:]
  private var answered: Asked?
  let workspace: Workspace

  init(_ workspace: Workspace, bot: Slug?, space: Slug) {
    self.workspace = workspace
    asked = Asked(bot: bot, space: space)
  }

  /// What was read is about these bots and this space. That of another space is never shown under its name.
  var isKnown: Bool { answered?.space == asked.space && answered?.bot == asked.bot }
  var isAnswered: Bool { answered == asked }
  var isSearch: Bool { answered?.isSearch == true }
  var isEmpty: Bool {
    things.isEmpty && lines.isEmpty && said.isEmpty && earlier.isEmpty && oldChats == nil
      && imports.isEmpty
  }

  // MARK: Reading

  /// Reads again as far as the owner had come, so that the list does not get shorter under their hand.
  func read() async {
    let asked = asked
    let isSame = answered == asked
    do {
      var first: KnownAnswer = try await workspace.load(asked.path(before: nil))
      var all = first.items ?? first.known ?? []
      while isSame, all.count < things.count, let next = first.next {
        let more: KnownAnswer = try await workspace.load(asked.path(before: next))
        all += more.items ?? []
        first.next = more.next
      }
      // The owner has asked for something else in the meantime.
      guard asked == self.asked else { return }
      (things, lines, said) = (all, first.lines ?? [], first.said ?? [])
      (earlier, oldChats, imports) = (first.earlier ?? [], first.oldChats, first.imports ?? [])
      (next, answered, problem) = (first.next, asked, nil)
    } catch is CancellationError {} catch {
      if asked == self.asked { problem = Words.problem(error) }
    }
  }

  func readMore() async throws {
    guard let next, !isReadingMore else { return }
    isReadingMore = true
    defer { isReadingMore = false }
    let asked = asked
    let more: KnownAnswer = try await workspace.load(asked.path(before: next))
    guard asked == self.asked, next == self.next else { return }
    let there = Set(things.map(\.id))
    things += (more.items ?? []).filter { !there.contains($0.id) }
    self.next = more.next
  }

  /// One conversation with an earlier assistant, page by page. It is kept nowhere here.
  func talk(_ ref: String, after: String? = nil) async throws -> EarlierTalk {
    let place = Asked(bot: nil, space: asked.space)
    return try await workspace.load(place.path(before: after, chat: ref))
  }

  // MARK: Changing

  func forget(_ thing: KnownThing) async throws {
    let answer: TombstoneAnswer = try await say(
      "POST /memory/forget",
      ["refs": .array([.string(thing.ref)]), "reason": .string("On the page of what is known")])
    change(thing.ref) { ($0.forgotten, $0.tombstoneId) = (true, answer.tombstoneId) }
  }

  /// One act may have forgotten more than one thing, and brings all of it back.
  func bringBack(_ thing: KnownThing) async throws {
    guard let undo = thing.tombstoneId else { return }
    let _: TombstoneAnswer = try await say("POST /memory/forget", ["undo": .string(undo)])
    for ref in things.filter({ $0.tombstoneId == undo }).map(\.ref) {
      change(ref) { ($0.forgotten, $0.tombstoneId) = (nil, nil) }
    }
  }

  /// The bot that the right value is written down for. The daemon keeps who knows the thing as it was.
  func correct(_ thing: KnownThing, to value: String, bots: [Slug]) async throws {
    guard let bot = thing.ownerBot ?? asked.bot ?? bots.first else { throw DaemonError.unreadable }
    let _: AddFactAnswer = try await say(
      "POST /memory/facts",
      [
        "space": .string(asked.space), "bot": .string(bot), "text": .string(value),
        "instead": .string(thing.ref),
      ])
    await read()
  }

  /// A sentence that the owner writes down. Of one bot the daemon decides who knows it; of all bots, all do.
  func add(_ words: String, by reader: Slug) async throws -> AddFactAnswer.Status {
    var body: JSONObject = [
      "space": .string(asked.space), "bot": .string(asked.bot ?? reader), "text": .string(words),
    ]
    if asked.bot == nil { body["to"] = .string("all") }
    let answer: AddFactAnswer = try await say("POST /memory/facts", body)
    await read()
    return answer.status
  }

  /// Nil: every bot of the space.
  func share(_ thing: KnownThing, with bot: Slug?) async throws {
    let to: JSONObject =
      bot.map { ["to": .string("bot"), "bot": .string($0)] } ?? ["to": .string("all")]
    let answer: AudienceAnswer = try await say(
      "POST /memory/audience", to.merging(["refs": .array([.string(thing.ref)])]) { $1 })
    change(thing.ref) { $0.knownTo = bot.map { [$0] } }
    changed[thing.ref] = answer.auditId
  }

  func undoShare(_ thing: KnownThing) async throws {
    guard let undo = changed[thing.ref] else { return }
    let _: AudienceAnswer = try await say("POST /memory/audience", ["undo": .string(undo)])
    changed[thing.ref] = nil
    await read()
  }

  /// A line of another part goes the way that this part has named.
  func undo(_ line: KnownLine) async throws {
    _ = try await workspace.now(
      Mutation(kind: .other, route: line.undo.route, body: line.undo.body))
    lines.removeAll { $0.id == line.id }
  }

  private func say<A: Decodable & Sendable>(
    _ route: String, _ body: JSONObject
  ) async throws -> A {
    try await workspace.now(Mutation(kind: .other, route: route, body: body), reading: A.self)
  }

  private func change(_ ref: String, _ how: (inout KnownThing) -> Void) {
    guard let index = things.firstIndex(where: { $0.ref == ref }) else { return }
    how(&things[index])
  }
}
