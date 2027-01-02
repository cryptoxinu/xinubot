import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

extension StageHost {
  /// Another number whenever a page has to read again what it keeps: after `news` of its own, after a removal, and after a
  /// jump over the log, of which no event tells.
  func readings(_ news: Int = 0) -> Int { 2 * (news + purges + jumps) + (isUnsure ? 1 : 0) }
}

/// The people of one space, and its organisations and places. Until the first answer the page shows them as this device read
/// them last.
@MainActor @Observable
final class PeopleModel {
  struct Asked: Equatable, Sendable {
    var space: Slug
    var words = ""
    /// Whom the owner looks at: each of the others then says which name stands if the two are one.
    var into: EntityId?

    fileprivate var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    fileprivate var isWhole: Bool { search.isEmpty && into == nil }

    var path: String {
      var parts = URLComponents()
      parts.path = "/entities"
      parts.queryItems = [URLQueryItem(name: "space", value: space)]
      if !search.isEmpty { parts.queryItems?.append(URLQueryItem(name: "q", value: search)) }
      if let into { parts.queryItems?.append(URLQueryItem(name: "into", value: into)) }
      // The daemon reads a plus as a space, and a telephone number begins with one.
      return (parts.string ?? parts.path).replacing("+", with: "%2B")
    }

    /// Of all that is searched for only the last answer stays, and nobody reads it again.
    fileprivate var name: String { isWhole ? "people/\(space)" : "people.found" }
  }

  private struct Held {
    let asked: Asked
    let read: ListRead<PeopleAnswer>
    var isCopy = false
  }

  var asked: Asked
  /// Why there is nothing to show.
  private(set) var problem: String?
  private var held: Held?
  private var purges: Int
  private let host: any StageHost

  init(_ host: any StageHost, space: Slug, into: EntityId? = nil) {
    self.host = host
    purges = host.purges
    asked = Asked(space: space, into: into)
  }

  /// Nothing of before a removal.
  private var shown: Held? { held.flatMap { host.isClean($0.read.purges) ? $0 : nil } }
  var people: [KnownPerson] { shown?.read.list.people ?? [] }
  var others: [KnownOther] { shown?.read.list.others ?? [] }
  /// Nobody of one space is ever shown under the name of another.
  var isKnown: Bool { shown?.asked.space == asked.space }
  var isAnswered: Bool { shown.map { $0.asked == asked && !$0.isCopy } ?? false }
  var isSearch: Bool { shown?.asked.search.isEmpty == false }

  /// Something was removed: what was read before goes, and with it a name that the owner has begun to write.
  func letGo() {
    guard purges != host.purges else { return }
    (purges, held, asked.words) = (host.purges, nil, "")
  }

  func showCopy() async {
    let asked = asked
    guard !isKnown, asked.isWhole,
      let copy = await host.copy(of: asked.name, as: PeopleAnswer.self),
      asked == self.asked, !isKnown
    else { return }
    held = Held(asked: asked, read: copy, isCopy: true)
  }

  func read() async {
    letGo()
    let asked = asked
    do {
      let read = try await Self.answer(asked, asked.name, host)
      letGo()
      // The owner has asked for something else in the meantime.
      guard asked == self.asked else { return }
      (held, problem) = (Held(asked: asked, read: read), nil)
    } catch is CancellationError {} catch {
      if asked == self.asked { problem = Words.problem(error) }
    }
  }

  private static func answer(
    _ asked: Asked, _ name: String, _ host: any StageHost
  ) async throws -> ListRead<PeopleAnswer> {
    try await host.readList(name, at: Date.now.millis) {
      do {
        return try PersonModel.decoded(await host.read(asked.path))
      } catch DaemonError.refused(let body)
        where body.code == .invalidArgument && asked.into != nil
      {
        // A Mac of before does not know the word `into`. Its people come without the name that would stand.
        var plain = asked
        plain.into = nil
        return try PersonModel.decoded(await host.read(plain.path))
      }
    }
  }

  /// Whoever this id stands for now: somebody who was joined to another is that other one.
  static func person(
    _ id: EntityId, in space: Slug, into: EntityId? = nil, keptAs name: String = "people.found",
    _ host: any StageHost
  ) async throws -> ListRead<PeopleAnswer> {
    try await answer(Asked(space: space, words: id, into: into), name, host)
  }
}

/// One person, and what the owner does with them.
@MainActor @Observable
final class PersonModel {
  enum Step: Equatable {
    case looking
    /// Who else they are.
    case picking
    case joining(KnownPerson)
    case splitting(Set<KnownPerson.Share>)
  }

  enum Done: Equatable {
    case joined
    /// With the person that came out of it.
    case split(KnownPerson)
  }

  /// Only a refusal from the Mac tells us that an edit was not saved.
  enum Notice: Equatable {
    case refreshed, notSaved

    var words: String {
      switch self {
      case .refreshed:
        "These details changed. Check the names, addresses and voice before you continue."
      case .notSaved:
        "Your edit was not saved because the details changed. Check the names, addresses and voice before trying again."
      }
    }
  }

  /// What the owner has picked for a split, and the record of which it is.
  struct Question: Equatable {
    let picked: [String]
    let state: String?

    fileprivate func path(_ id: EntityId) throws -> String {
      var parts = URLComponents()
      parts.path = "/entities/\(id)/parts"
      let handles = String(decoding: try JSONEncoder().encode(picked), as: UTF8.self)
      parts.queryItems = [URLQueryItem(name: "handles", value: handles)]
      return (parts.string ?? parts.path).replacing("+", with: "%2B")
    }
  }

  struct Preview: Equatable {
    let of: Question
    /// Nil: a Mac of before cannot say it.
    let parts: EntityParts?
    var usesFormerName = false

    var former: EntityPart? {
      guard let parts else { return nil }
      return [parts.picked, parts.rest].first { $0.formerName != nil }
    }

    var fields: JSONObject {
      var body: JSONObject = ["handles": .array(of.picked.map(JSONValue.string))]
      if usesFormerName, let name = former?.formerName { body["useFormerName"] = .string(name) }
      return body
    }
  }

  private struct Held {
    let person: KnownPerson
    /// The count of removals at which they were asked for.
    let purges: Int
    /// As this device read them last. Nothing is changed by it.
    var isCopy = false
  }

  let space: Slug
  var step = Step.looking {
    didSet {
      if step != oldValue {
        notice = nil
        lastPreview = nil
      }
    }
  }
  private(set) var notice: Notice?
  /// Whose name stands, of two that the owner gave.
  private var kept: EntityId?
  private(set) var previewProblem: String?
  private var lastPreview: Preview?
  private var held: Held?
  private(set) var isGone = false
  private(set) var problem: String?
  private(set) var isBusy = false
  private(set) var done: Done?
  private var id: EntityId
  private var purges: Int
  private let host: any StageHost

  init(_ id: EntityId, in space: Slug, _ host: any StageHost) {
    (self.id, self.space, self.host) = (id, space, host)
    purges = host.purges
  }

  private var shown: Held? { held.flatMap { host.isClean($0.purges) ? $0 : nil } }
  /// Nobody of before a removal.
  var person: KnownPerson? { shown?.person }
  /// As the Mac has said it. Only on that anything is changed.
  private var fresh: KnownPerson? { shown.flatMap { $0.isCopy ? nil : $0.person } }
  var canChange: Bool { fresh != nil }

  // MARK: Reading

  private var name: String { "person/\(id)" }

  /// Something was removed: what was read before goes, and with it what the owner was about to do.
  func letGo() {
    guard purges != host.purges else { return }
    (purges, held, step, done) = (host.purges, nil, .looking, nil)
    notice = nil
    (lastPreview, previewProblem, isGone) = (nil, nil, false)
  }

  func showCopy() async {
    guard shown == nil, let copy = await host.copy(of: name, as: PeopleAnswer.self),
      shown == nil, let person = copy.list.people.first
    else { return }
    held = Held(person: person, purges: copy.purges, isCopy: true)
  }

  func read() async {
    letGo()
    do {
      let read = try await PeopleModel.person(id, in: space, keptAs: name, host)
      letGo()
      guard let now = read.list.people.first else {
        (held, step, isGone, problem) = (nil, .looking, true, nil)
        return
      }
      let was = person
      take(now, read.purges)
      try await readStep(now, isOther: was != nil && was?.state != now.state)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func take(_ now: KnownPerson, _ purges: Int) {
    held = Held(person: now, purges: purges)
    (id, isGone, problem) = (now.entityId, false, nil)
  }

  /// What the owner is about to say yes to is what the Mac knows now.
  private func readStep(_ now: KnownPerson, isOther: Bool) async throws {
    switch step {
    case .looking, .picking: break
    case .joining(let other):
      let read = try await PeopleModel.person(
        other.entityId, in: space, into: now.entityId, host)
      letGo()
      guard step == .joining(other) else { return }
      if let theirs = read.list.people.first {
        // They are one already when the answer to the act did not come through.
        guard theirs.entityId != now.entityId else {
          step = .looking
          return
        }
        step = .joining(theirs)
        if isOther || theirs.state != other.state { notice = .refreshed }
      } else {
        step = .picking
      }
    case .splitting(let picked):
      step = Self.splitting(now, picked)
      if isOther { notice = .refreshed }
      await readPreview()
    }
  }

  private static func splitting(_ now: KnownPerson, _ picked: Set<KnownPerson.Share>) -> Step {
    now.shares.count > 1 ? .splitting(picked.intersection(now.shares)) : .looking
  }

  /// The Mac has done nothing, for these are not the records that the owner saw. The person of this page is the first of them.
  private func show(_ present: [KnownPerson], _ purges: Int) async {
    defer {
      if person != nil, host.purges == purges { notice = .notSaved }
    }
    guard let now = present.first else { return await read() }
    take(now, purges)
    switch step {
    case .looking, .picking: break
    case .joining:
      step = present.dropFirst().first.map(Step.joining) ?? .looking
      // Which name stands is told only of whom the page asks for.
      await read()
    case .splitting(let picked):
      step = Self.splitting(now, picked)
      await readPreview()
    }
  }

  // MARK: What a split would make

  /// Nil: nothing is picked, or all of it.
  var question: Question? {
    guard case .splitting(let picked) = step, let person, !picked.isEmpty,
      picked.count < person.shares.count
    else { return nil }
    return Question(
      picked: person.shares.filter(picked.contains).map(\.sent), state: person.state)
  }

  /// Only for what is picked now.
  var preview: Preview? { lastPreview?.of == question ? lastPreview : nil }

  func toggleFormerName() {
    guard preview?.former != nil else { return }
    lastPreview?.usesFormerName.toggle()
  }

  func readPreview() async {
    guard let question, preview == nil else { return }
    previewProblem = nil
    guard question.state != nil else {
      lastPreview = Preview(of: question, parts: nil)
      return
    }
    do {
      let path = try question.path(id)
      let read: ListRead<EntityParts> = try await host.readList(
        "person.parts", at: Date.now.millis
      ) { try Self.decoded(await host.read(path)) }
      letGo()
      if question == self.question { lastPreview = Preview(of: question, parts: read.list) }
    } catch is CancellationError {} catch {
      if question == self.question { previewProblem = Words.problem(error) }
    }
  }

  // MARK: Changing

  /// Not before the owner could read what comes of it.
  var canSplit: Bool { preview != nil }

  func toggle(_ share: KnownPerson.Share) {
    guard case .splitting(let picked) = step else { return }
    step = .splitting(picked.symmetricDifference([share]))
  }

  /// Whose name the owner has picked, of the two before them.
  var keptName: EntityId? {
    guard case .joining(let other) = step, let person else { return nil }
    return [person.entityId, other.entityId].first { $0 == kept }
  }

  func keepName(of one: EntityId) { kept = one }

  /// Not before the owner has said which of their two names stands.
  var canJoin: Bool {
    guard case .joining(let other) = step else { return false }
    return !other.asksForName || keptName != nil
  }

  func join() async throws {
    guard canJoin, case .joining(let other) = step, let person = fresh else { return }
    var fields: JSONObject = ["from": .string(other.entityId)]
    if other.asksForName {
      let name: EntityMergeRequest.Name = keptName == other.entityId ? .from : .into
      fields["name"] = .string(name.rawValue)
    }
    try await change {
      let now = try await say("merge", fields, of: [person, other])
      take(now, purges)
      (step, done) = (.looking, .joined)
    }
  }

  func split() async throws {
    guard let preview, let person = fresh else { return }
    try await change {
      let other = try await say("split", preview.fields, of: [person])
      (step, done) = (.looking, .split(other))
      await read()
    }
  }

  /// Nil: the voice of whoever they are to the owner.
  func pin(_ voice: Slug?) async throws {
    guard let person = fresh else { return }
    try await change {
      let now = try await say(
        "voice", ["voice": voice.map(JSONValue.string) ?? .null], of: [person])
      take(now, purges)
    }
  }

  /// `seen`: the records as the page shows them. The Mac does nothing when they are others by now.
  private func say(
    _ act: String, _ fields: JSONObject, of seen: [KnownPerson]
  ) async throws -> KnownPerson {
    var body = fields
    let states = seen.compactMap { one in
      one.state.map { JSONValue.object(["entityId": .string(one.entityId), "state": .string($0)]) }
    }
    // A Mac of before sends no states, and does not know the word.
    if states.count == seen.count { body["seen"] = .array(states) }
    let asked = host.purges
    let answer = try await host.now(
      Mutation(kind: .other, route: "POST /entities/\(id)/\(act)", body: body))
    // It is done, and what it says can be of before a removal. So the page reads anew.
    guard host.purges == asked else { throw CancellationError() }
    return try Self.decoded(JSONEncoder().encode(answer))
  }

  private func change(_ work: @MainActor () async throws -> Void) async throws {
    guard !isBusy else { return }
    (isBusy, done, notice) = (true, nil, nil)
    defer { isBusy = false }
    let asked = host.purges
    do { try await work() } catch DaemonError.refused(let body)
      where body.code == .conflict && body.details?["people"] != nil && host.purges == asked
    {
      await show(Self.people(in: body), asked)
    } catch {
      // It may have happened all the same, so the page shows what is there.
      lastPreview = nil
      await read()
      throw error
    }
  }

  static func decoded<Value: Decodable>(_ data: Data) throws -> Value {
    guard let value = try? JSONDecoder().decode(Value.self, from: data) else {
      throw DaemonError.unreadable
    }
    return value
  }

  private static func people(in body: ErrorBody) -> [KnownPerson] {
    guard let present = body.details?["people"], let data = try? JSONEncoder().encode(present)
    else {
      return []
    }
    return (try? decoded(data)) ?? []
  }

  /// The voices that can be theirs: those of the space, and those that nobody hears yet. One never stands in two spaces.
  static func offered(
    _ voices: [VoicesModel.Voice], _ audiences: Audiences?, in space: Slug, but now: Slug?
  ) -> [VoicesModel.Voice] {
    guard let audiences else { return [] }
    return voices.filter { voice in
      voice.slug != now && voice.slug != AudiencesPage.ownTalks
        && [nil, space].contains(audiences.space(of: voice.slug))
    }
  }
}
