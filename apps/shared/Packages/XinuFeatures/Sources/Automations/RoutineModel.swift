import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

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
  private(set) var kept: RoutineDraft?
  /// Who leaves the page finds the change again.
  var draft: RoutineDraft? {
    didSet {
      // What was refused was the change as it stood before.
      if oldValue?.fields != draft?.fields { problem = nil }
      list.shelf.drafts["\(bot)/\(slug)"] =
        if isChanged, let kept, let draft {
          RoutineShelf.Left(from: kept, draft: draft)
        } else {
          nil
        }
    }
  }
  /// The routine as another device made it while the owner was changing it here.
  private(set) var theirs: RoutineDraft?
  private(set) var saved: String?
  private(set) var problem: Problem?
  private(set) var isSaving = false

  init(bot: Slug, slug: Slug, stage: Stage, now: @escaping () -> Date = { .now }) {
    (self.bot, self.slug) = (bot, slug)
    list = RoutinesModel(bot: bot, stage: stage, now: now)
    if let left = list.shelf.drafts["\(bot)/\(slug)"] { (kept, draft) = (left.from, left.draft) }
  }

  var view: AutomationView? { list.routine(bot, slug) }
  var isChanged: Bool {
    guard let draft, let kept else { return false }
    return draft.fields != kept.fields
  }
  var canSave: Bool { isChanged && theirs == nil && !isSaving && list.isLive }

  func load() async {
    await list.load()
    guard let view, list.problem == nil else { return }
    if let kept, kept.version == view.version { return }
    do {
      let newest = try await read(view)
      if isChanged, let draft, draft.fields != newest.fields {
        theirs = newest
      } else {
        take(newest)
      }
    } catch is CancellationError {} catch { say(error) }
  }

  private func take(_ newest: RoutineDraft) {
    (kept, draft, theirs) = (newest, newest, nil)
    problem = nil
  }

  /// What a change starts from: the newest that waits, else what is in force. Of one that is on and asks for nothing
  /// only its file has all of it.
  private func read(_ view: AutomationView) async throws -> RoutineDraft {
    if let sheet = view.sheet {
      return RoutineDraft(sheet.automation, version: view.version, when: sheet.when)
    }
    let path = "bots/\(view.bot)/automations/\(view.slug)/automation.json"
    let file = try JSONDecoder().decode(
      HomeFile.self,
      from: await list.stage.host.read(ReadPath.path("/home/file", ["path": path])))
    guard
      case .object(let fields)? = try? JSONDecoder().decode(
        JSONValue.self, from: Data(file.text.utf8)),
      fields["slug"] == .string(view.slug)
    else { throw DaemonError.unreadable }
    return RoutineDraft(fields, version: view.version, when: view.when)
  }

  /// Saving starts nothing. The version that was approved goes on until the owner approves this one.
  func save() async {
    guard canSave else { return }
    isSaving = true
    defer { isSaving = false }
    (saved, problem) = (nil, nil)
    // Another device may have saved one in the meantime. The Mac would put this one over it without a word.
    await load()
    if let words = list.problem {
      problem = Problem(words: words, canTryAgain: true)
      return
    }
    guard let view else {
      problem = Problem(words: "This routine is no longer there.", canTryAgain: false)
      return
    }
    guard theirs == nil, isChanged, let draft else { return }
    do {
      let answer = try await list.stage.host.now(
        Mutation(
          kind: .other, route: "PUT /automations/\(bot)/\(slug)",
          body: ["automation": .object(draft.fields)])
      ).read(AutomationPutAnswer.self)
      var mine = draft
      mine.version = answer.ref.version
      take(mine)
      saved = RoutineWords.saved(answer, wasApproved: view.approvedVersion != nil)
      await list.load()
      // The Mac says in its own words when it starts now.
      if let view = self.view, view.version == mine.version, let newest = try? await read(view) {
        take(newest)
      }
    } catch is CancellationError {} catch {
      say(error)
      // It may have been saved all the same, or another one was faster. The answer to either is in the list.
      await load()
    }
  }

  private func say(_ error: any Error) {
    problem = Problem(
      words: RoutineWords.problem(error), canTryAgain: RoutineWords.canTryAgain(error))
  }

  // MARK: Two versions

  /// The owner has read both, and theirs goes over the other one.
  func keepMine() async {
    guard let theirs else { return }
    (kept, self.theirs) = (theirs, nil)
    draft?.version = theirs.version
    await save()
  }
  func takeTheirs() {
    guard let theirs else { return }
    take(theirs)
  }

  func drop() {
    draft = kept
    (problem, theirs) = (nil, nil)
  }
}
