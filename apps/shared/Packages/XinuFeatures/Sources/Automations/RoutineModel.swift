import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A routine that is open: what a change starts from, the change, and what another device made of it meanwhile.
struct OpenRoutine {
  var kept: RoutineDraft
  var draft: RoutineDraft
  var theirs: RoutineDraft?
  /// Up to which removal its words are clean.
  let purges: Int

  var isChanged: Bool { draft.fields != kept.fields }
}

/// One routine and the change that the owner is making to it. A change is kept until it is saved or dropped, whatever
/// another device does meanwhile.
@MainActor @Observable
final class RoutineModel {
  /// Why it was not saved, and whether the same once more can help.
  struct Problem: Equatable {
    let words: String
    let canTryAgain: Bool
  }

  let list: RoutinesModel
  let bot: Slug
  let slug: Slug
  /// After a removal it is nothing, until the routine has been read again: its words may be among those that went.
  private var open: OpenRoutine?
  private var current: OpenRoutine? {
    open.flatMap { list.stage.host.isClean($0.purges) ? $0 : nil }
  }
  var kept: RoutineDraft? { current?.kept }
  /// The routine as another device made it while the owner was changing it here.
  var theirs: RoutineDraft? { current?.theirs }
  /// Who leaves the page finds the change again.
  var draft: RoutineDraft? {
    get { current?.draft }
    set {
      guard var now = current, let newValue else { return }
      // What was refused was the change as it stood before.
      if now.draft.fields != newValue.fields { problem = nil }
      now.draft = newValue
      put(now)
    }
  }
  private(set) var saved: String?
  private(set) var problem: Problem?
  private(set) var isSaving = false

  init(bot: Slug, slug: Slug, stage: Stage, now: @escaping () -> Date = { .now }) {
    (self.bot, self.slug) = (bot, slug)
    list = RoutinesModel(bot: bot, stage: stage, now: now)
    open = list.shelf.drafts[place]
  }

  private var place: String { "\(bot)/\(slug)" }
  private func put(_ now: OpenRoutine?) {
    open = now
    list.shelf.drafts[place] = now.flatMap { $0.isChanged ? $0 : nil }
  }

  var view: AutomationView? { list.routine(bot, slug) }
  var isChanged: Bool { current?.isChanged ?? false }
  /// Who is asked for the version on this page. When the owner has chosen another way here, only the Mac knows who that is.
  var minds: String? {
    guard let view, let models = view.sheet == nil ? view.models : view.sheet?.models
    else { return nil }
    if let draft, let kept, draft["model"] != kept["model"] || draft["models"] != kept["models"] {
      return RoutineWords.mindsChange
    }
    return RoutineWords.minds(models)
  }
  /// Also while only a copy stands here: saving reads the newest first, and does nothing without it.
  var canSave: Bool {
    isChanged && theirs == nil && !isSaving && list.stage.host.link.isLive
  }

  /// False: the newest could not be read, so what stands here may be behind it.
  @discardableResult func load() async -> Bool {
    let isNewest = await loadNewest()
    if let open, open.purges != list.stage.host.purges {
      if open.isChanged { list.shelf.lost.insert(place) }
      put(nil)
      return await load()
    }
    // Whoever looks next tells the owner, when this look has ended early.
    guard !Task.isCancelled, list.shelf.lost.remove(place) != nil else { return isNewest }
    // The change was made to words that may be gone, and saving it would bring them back.
    problem = Problem(words: Self.dropped, canTryAgain: false)
    return false
  }

  private func loadNewest() async -> Bool {
    await list.showCopy()
    if open == nil, let view, let copy = await copy(of: view), open == nil { take(copy) }
    await list.load()
    guard list.problem == nil, list.canAct else { return false }
    guard let view else { return true }
    if open != nil, current == nil { return false }
    if let kept, kept.version == view.version, kept.tag == view.tag { return true }
    do {
      let newest = try await read(view)
      if let current, current.isChanged, current.draft.fields != newest.draft.fields {
        var both = current
        both.theirs = newest.draft
        put(both)
      } else {
        take(newest)
      }
      return true
    } catch is CancellationError { return false } catch {
      say(error)
      return false
    }
  }

  /// One that a removal has overtaken is not shown: `current` leaves it out, and it is read again.
  private func take(_ newest: Newest) {
    put(OpenRoutine(kept: newest.draft, draft: newest.draft, theirs: nil, purges: newest.purges))
    problem = nil
  }

  /// A routine as it was read, and up to which removal it is clean.
  private struct Newest {
    let draft: RoutineDraft
    let purges: Int
  }

  /// What a change starts from: the newest that waits, else what is in force. Of one that is on and asks for nothing
  /// only its file has all of it.
  private func read(_ view: AutomationView) async throws -> Newest {
    if let newest = waiting(in: view) { return newest }
    let host = list.stage.host
    let whole = try await host.readList(Whole.name(view), at: list.now.millis) {
      let path = "bots/\(view.bot)/automations/\(view.slug)/automation.json"
      let file = try JSONDecoder().decode(
        HomeFile.self, from: await host.read(ReadPath.path("/home/file", ["path": path])))
      guard
        case .object(let fields)? = try? JSONDecoder().decode(
          JSONValue.self, from: Data(file.text.utf8)),
        fields["slug"] == .string(view.slug)
      else { throw DaemonError.unreadable }
      return Whole(version: view.version, tag: view.tag, fields: fields)
    }
    return newest(whole, view)
  }

  /// All of one that is in force, as this device keeps it beside the list.
  private struct Whole: Codable, Sendable {
    let version: Int
    let tag: String?
    let fields: JSONObject

    static func name(_ view: AutomationView) -> String { "routine/\(view.place)" }
  }

  /// The same without the Mac. Of another one than the list has it says nothing.
  private func copy(of view: AutomationView) async -> Newest? {
    if let newest = waiting(in: view) { return newest }
    guard let whole = await list.stage.host.copy(of: Whole.name(view), as: Whole.self),
      whole.list.version == view.version, whole.list.tag == view.tag
    else { return nil }
    return newest(whole, view)
  }

  private func waiting(in view: AutomationView) -> Newest? {
    guard let sheet = view.sheet, let read = list.read else { return nil }
    return Newest(
      draft: RoutineDraft(
        sheet.automation, version: view.version, tag: view.tag, when: sheet.when),
      purges: read.purges)
  }
  private func newest(_ whole: ListRead<Whole>, _ view: AutomationView) -> Newest {
    Newest(
      draft: RoutineDraft(
        whole.list.fields, version: whole.list.version, tag: whole.list.tag, when: view.when),
      purges: whole.purges)
  }

  static let dropped =
    "Something was removed from your Mac, or it came back from a backup, so your change was dropped. Make it again if you still want it."

  static let notRead =
    "The newest of it could not be read, so nothing was saved. Your change is still here."

  /// Saving starts nothing. The version that was approved goes on until the owner approves this one.
  func save() async {
    guard canSave else { return }
    isSaving = true
    defer { isSaving = false }
    (saved, problem) = (nil, nil)
    // Another device may have saved one in the meantime. Then the owner sees both before anything is sent.
    guard await load() else {
      guard !Task.isCancelled, problem?.words != Self.dropped else { return }
      // There may be a change that nobody here has seen, so nothing goes over it.
      problem = Problem(words: Self.notRead, canTryAgain: true)
      return
    }
    guard let view else {
      problem = Problem(words: "This routine is no longer there.", canTryAgain: false)
      return
    }
    guard theirs == nil, isChanged, let draft else { return }
    let purges = list.stage.host.purges
    // The Mac writes nothing when it has another one by now.
    var body: JSONObject = [
      "automation": .object(draft.fields), "baseVersion": .integer(Int64(draft.version)),
    ]
    body["baseTag"] = draft.tag.map { .string($0) }
    do {
      let answer = try await list.stage.host.now(
        Mutation(kind: .other, route: "PUT /automations/\(bot)/\(slug)", body: body)
      ).read(AutomationPutAnswer.self)
      var mine = draft
      (mine.version, mine.tag) = (answer.ref.version, answer.tag)
      take(Newest(draft: mine, purges: purges))
      await list.load()
      saved = RoutineWords.saved(answer, self.view ?? view)
      // The Mac says in its own words when it starts now.
      if let view = self.view, view.version == mine.version, view.tag == mine.tag,
        let newest = try? await read(view)
      {
        take(newest)
      }
    } catch is CancellationError {} catch {
      // It may have been saved all the same, or another one was faster. The answer to either is in the list.
      await load()
      if isChanged, theirs == nil { say(error) }
    }
  }

  private func say(_ error: any Error) {
    problem = Problem(
      words: RoutineWords.problem(error), canTryAgain: RoutineWords.canTryAgain(error))
  }

  // MARK: Two versions

  /// The owner has read both, and theirs goes over the other one.
  func keepMine() async {
    guard var now = current, let theirs = now.theirs else { return }
    (now.kept, now.theirs) = (theirs, nil)
    (now.draft.version, now.draft.tag) = (theirs.version, theirs.tag)
    put(now)
    await save()
  }
  func takeTheirs() {
    guard let current, let theirs = current.theirs else { return }
    take(Newest(draft: theirs, purges: current.purges))
  }

  func drop() {
    if let current { take(Newest(draft: current.kept, purges: current.purges)) }
    problem = nil
  }
}
