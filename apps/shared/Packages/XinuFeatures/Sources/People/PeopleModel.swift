import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The people of one space, read while a page is there and kept nowhere on this device.
@MainActor @Observable
final class PeopleModel {
  struct Asked: Equatable, Sendable {
    var space: Slug
    var words = ""
    /// Whom the owner looks at: each of the others then says which name stands if the two are one.
    var into: EntityId?

    fileprivate var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    fileprivate var path: String {
      var parts = URLComponents()
      parts.path = "/entities"
      parts.queryItems = [URLQueryItem(name: "space", value: space)]
      if !search.isEmpty { parts.queryItems?.append(URLQueryItem(name: "q", value: search)) }
      if let into { parts.queryItems?.append(URLQueryItem(name: "into", value: into)) }
      // The daemon reads a plus as a space, and a telephone number begins with one.
      return (parts.string ?? parts.path).replacing("+", with: "%2B")
    }
  }

  var asked: Asked
  private(set) var people: [KnownPerson] = []
  private(set) var others: [KnownOther] = []
  /// Why there is nothing to show.
  private(set) var problem: String?
  private var answered: Asked?
  private let workspace: Workspace

  init(_ workspace: Workspace, space: Slug, into: EntityId? = nil) {
    self.workspace = workspace
    asked = Asked(space: space, into: into)
  }

  /// Nobody of one space is ever shown under the name of another.
  var isKnown: Bool { answered?.space == asked.space }
  var isAnswered: Bool { answered == asked }
  var isSearch: Bool { answered?.search.isEmpty == false }

  func read() async {
    let asked = asked
    do {
      let answer: PeopleAnswer = try await workspace.load(asked.path)
      // The owner has asked for something else in the meantime.
      guard asked == self.asked else { return }
      (people, others) = (answer.people, answer.others)
      (answered, problem) = (asked, nil)
    } catch is CancellationError {} catch {
      if asked == self.asked { problem = Words.problem(error) }
    }
  }

  /// Whoever this id stands for now: somebody who was joined to another is that other one.
  static func person(
    _ id: EntityId, in space: Slug, into: EntityId? = nil, _ workspace: Workspace
  ) async throws -> KnownPerson? {
    let asked = Asked(space: space, words: id, into: into)
    let answer: PeopleAnswer = try await workspace.load(asked.path)
    return answer.people.first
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
    case splitting(Set<KnownPerson.Handle>)
  }

  enum Done: Equatable {
    case joined
    /// With the person that came out of it.
    case split(KnownPerson)
  }

  /// The addresses that the owner has picked for a split, and the record of which they are.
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
  }

  let space: Slug
  var step = Step.looking { didSet { if step != oldValue { hasChanged = false } } }
  /// What the owner was deciding on is something else by now, and the page shows how it is.
  private(set) var hasChanged = false
  private(set) var previewProblem: String?
  private var lastPreview: Preview?
  private(set) var person: KnownPerson?
  private(set) var isGone = false
  private(set) var problem: String?
  private(set) var isBusy = false
  private(set) var done: Done?
  private var id: EntityId
  private let workspace: Workspace

  init(_ id: EntityId, in space: Slug, _ workspace: Workspace) {
    (self.id, self.space, self.workspace) = (id, space, workspace)
  }

  // MARK: Reading

  func read() async {
    do {
      guard let now = try await PeopleModel.person(id, in: space, workspace) else {
        (person, step, isGone, problem) = (nil, .looking, true, nil)
        return
      }
      let was = person
      (person, id, isGone, problem) = (now, now.entityId, false, nil)
      try await readStep(now, was)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// What the owner is about to say yes to is what the Mac knows now.
  private func readStep(_ now: KnownPerson, _ was: KnownPerson?) async throws {
    let isOther = was != nil && was != now
    switch step {
    case .looking, .picking: break
    case .joining(let other):
      let theirs = try await PeopleModel.person(
        other.entityId, in: space, into: now.entityId, workspace)
      guard step == .joining(other) else { return }
      if let theirs {
        // They are one already when the answer to the act did not come through.
        guard theirs.entityId != now.entityId else {
          step = .looking
          return
        }
        step = .joining(theirs)
        if isOther || theirs != other { hasChanged = true }
      } else {
        step = .picking
      }
    case .splitting(let picked):
      step = Self.splitting(now, picked)
      if isOther { hasChanged = true }
      await readPreview()
    }
  }

  private static func splitting(_ now: KnownPerson, _ picked: Set<KnownPerson.Handle>) -> Step {
    now.handles.count > 1 ? .splitting(picked.intersection(now.handles)) : .looking
  }

  /// The Mac has done nothing, for these are not the records that the owner saw. The person of this page is the first of them.
  private func show(_ present: [KnownPerson]) async {
    guard let now = present.first else { return await read() }
    (person, id) = (now, now.entityId)
    switch step {
    case .looking, .picking: break
    case .joining: step = present.dropFirst().first.map(Step.joining) ?? .looking
    case .splitting(let picked): step = Self.splitting(now, picked)
    }
    hasChanged = true
    await readPreview()
  }

  // MARK: What a split would make

  /// Nil: none of the addresses are picked, or all of them.
  var question: Question? {
    guard case .splitting(let picked) = step, let person, !picked.isEmpty,
      picked.count < person.handles.count
    else { return nil }
    return Question(
      picked: person.handles.filter(picked.contains).map(\.value), state: person.state)
  }

  /// Only for what is picked now.
  var preview: Preview? { lastPreview?.of == question ? lastPreview : nil }

  func readPreview() async {
    guard let question, preview == nil else { return }
    previewProblem = nil
    guard question.state != nil else {
      lastPreview = Preview(of: question, parts: nil)
      return
    }
    do {
      let parts: EntityParts = try await workspace.load(question.path(id))
      if question == self.question { lastPreview = Preview(of: question, parts: parts) }
    } catch is CancellationError {} catch {
      if question == self.question { previewProblem = Words.problem(error) }
    }
  }

  // MARK: Changing

  /// Not before the owner could read what comes of it.
  var canSplit: Bool { preview != nil }

  func toggle(_ handle: KnownPerson.Handle) {
    guard case .splitting(let picked) = step else { return }
    step = .splitting(picked.symmetricDifference([handle]))
  }

  func join() async throws {
    guard case .joining(let other) = step, let person else { return }
    try await change {
      let now = try await say(
        "merge", ["from": .string(other.entityId)], of: [person, other])
      (self.person, step, done) = (now, .looking, .joined)
    }
  }

  func split() async throws {
    guard canSplit, let question, let person else { return }
    let values = question.picked.map(JSONValue.string)
    try await change {
      let other = try await say("split", ["handles": .array(values)], of: [person])
      (step, done) = (.looking, .split(other))
      await read()
    }
  }

  /// Nil: the voice of whoever they are to the owner.
  func pin(_ voice: Slug?) async throws {
    guard let person else { return }
    try await change {
      self.person = try await say(
        "voice", ["voice": voice.map(JSONValue.string) ?? .null], of: [person])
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
    return try await workspace.now(
      Mutation(kind: .other, route: "POST /entities/\(id)/\(act)", body: body),
      reading: KnownPerson.self)
  }

  private func change(_ work: @MainActor () async throws -> Void) async throws {
    guard !isBusy else { return }
    (isBusy, done, hasChanged) = (true, nil, false)
    defer { isBusy = false }
    do { try await work() } catch DaemonError.refused(let body)
      where body.code == .conflict && body.details?["people"] != nil
    {
      await show(Self.people(in: body))
    } catch {
      // It may have happened all the same, so the page shows what is there.
      await read()
      throw error
    }
  }

  private static func people(in body: ErrorBody) -> [KnownPerson] {
    guard let data = try? JSONEncoder().encode(body.details) else { return [] }
    return (try? JSONDecoder().decode(PeopleAnswer.self, from: data))?.people ?? []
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
