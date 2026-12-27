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

    fileprivate var search: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    fileprivate var path: String {
      var parts = URLComponents()
      parts.path = "/entities"
      parts.queryItems = [URLQueryItem(name: "space", value: space)]
      if !search.isEmpty { parts.queryItems?.append(URLQueryItem(name: "q", value: search)) }
      // The daemon reads a plus as a space, and a telephone number begins with one.
      return (parts.string ?? parts.path).replacing("+", with: "%2B")
    }
  }

  var asked: Asked
  private(set) var people: [KnownPerson] = []
  /// Why there is nothing to show.
  private(set) var problem: String?
  private var answered: Asked?
  private let workspace: Workspace

  init(_ workspace: Workspace, space: Slug) {
    self.workspace = workspace
    asked = Asked(space: space)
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
      (people, answered, problem) = (answer.people, asked, nil)
    } catch is CancellationError {} catch {
      if asked == self.asked { problem = Words.problem(error) }
    }
  }

  /// Whoever this id stands for now: somebody who was joined to another is that other one.
  static func person(
    _ id: EntityId, in space: Slug, _ workspace: Workspace
  ) async throws -> KnownPerson? {
    let answer: PeopleAnswer = try await workspace.load(Asked(space: space, words: id).path)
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

  let space: Slug
  var step = Step.looking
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
      (person, id, isGone, problem) = (now, now.entityId, false, nil)
      try await readStep(now)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// What the owner is about to say yes to is what the Mac knows now.
  private func readStep(_ now: KnownPerson) async throws {
    switch step {
    case .looking, .picking: break
    case .joining(let other):
      let theirs = try await PeopleModel.person(other.entityId, in: space, workspace)
      guard step == .joining(other) else { return }
      if let theirs {
        // They are one already when the answer to the act did not come through.
        step = theirs.entityId == now.entityId ? .looking : .joining(theirs)
      } else {
        step = .picking
      }
    case .splitting(let picked):
      step = now.handles.count > 1 ? .splitting(picked.intersection(now.handles)) : .looking
    }
  }

  // MARK: Changing

  /// Some of the addresses, and not all of them.
  var canSplit: Bool {
    guard case .splitting(let picked) = step, let person else { return false }
    return !picked.isEmpty && picked.count < person.handles.count
  }

  func toggle(_ handle: KnownPerson.Handle) {
    guard case .splitting(let picked) = step else { return }
    step = .splitting(picked.symmetricDifference([handle]))
  }

  func join() async throws {
    guard case .joining(let other) = step else { return }
    try await change {
      let now = try await say("merge", ["from": .string(other.entityId)])
      (person, step, done) = (now, .looking, .joined)
    }
  }

  func split() async throws {
    guard canSplit, case .splitting(let picked) = step, let person else { return }
    let values = person.handles.filter(picked.contains).map { JSONValue.string($0.value) }
    try await change {
      let other = try await say("split", ["handles": .array(values)])
      (step, done) = (.looking, .split(other))
      await read()
    }
  }

  /// Nil: the voice of whoever they are to the owner.
  func pin(_ voice: Slug?) async throws {
    try await change {
      person = try await say("voice", ["voice": voice.map(JSONValue.string) ?? .null])
    }
  }

  private func say(_ act: String, _ body: JSONObject) async throws -> KnownPerson {
    try await workspace.now(
      Mutation(kind: .other, route: "POST /entities/\(id)/\(act)", body: body),
      reading: KnownPerson.self)
  }

  private func change(_ work: @MainActor () async throws -> Void) async throws {
    guard !isBusy else { return }
    (isBusy, done) = (true, nil)
    defer { isBusy = false }
    do { try await work() } catch {
      // It may have happened all the same, so the page shows what is there.
      await read()
      throw error
    }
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
