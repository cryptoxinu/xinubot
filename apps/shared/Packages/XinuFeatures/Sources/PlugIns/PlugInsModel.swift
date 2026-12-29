import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The plug-ins of the owner as the daemon has them now. The app keeps none of it, and every change is one of the daemon:
/// a signature installs, another one turns a skill on, and nothing here runs anything.
@MainActor @Observable
final class PlugInsModel {
  let workspace: Workspace
  @ObservationIgnored let stage: Stage
  @ObservationIgnored private let pause: Duration
  private(set) var all: [ExtensionShown]?
  /// Why there is nothing to show.
  private(set) var unread: String?
  /// Why the last tap did not go through.
  private(set) var problem: String?
  private(set) var isBusy = false
  /// What the page has the Mac look for. It ends with the page.
  @ObservationIgnored private var looking: Task<PlugInImport.Report, any Error>?

  init(_ workspace: Workspace, _ stage: Stage, pause: Duration = .seconds(2)) {
    self.workspace = workspace
    self.stage = stage
    self.pause = pause
  }

  func plugIn(_ id: String) -> ExtensionShown? { all?.first { $0.id == id } }
  var waiting: [ExtensionShown] { (all ?? []).filter { $0.proposalId != nil } }
  var others: [ExtensionShown] { (all ?? []).filter { $0.proposalId == nil } }
  var canAct: Bool { !isBusy && workspace.link.isLive }

  func read() async {
    do {
      let answer: ExtensionsAnswer = try await workspace.load("/extensions")
      all = answer.extensions
      unread = nil
    } catch is CancellationError {} catch { unread = Words.problem(error) }
  }

  /// While the Mac fetches one again, its page says what comes of it.
  var isLooking: Bool { (all ?? []).contains { $0.off?.found == .looking } }
  func follow() async {
    while isLooking {
      do { try await Task.sleep(for: pause) } catch { return }
      await read()
    }
  }

  // MARK: What the owner signs

  /// Shows the exact text that the daemon has for it, and signs that one.
  func sign(_ proposal: ProposalId) async {
    await attempt {
      guard let asked = try await self.workspace.suggestion(proposal) else {
        self.problem = PlugInWords.answered
        return
      }
      await self.stage.perform(.sign(.owner(asked.yes)), card: nil)
    }
  }

  func decline(_ proposal: ProposalId) async {
    await attempt {
      try await self.workspace.now(
        Mutation(
          kind: .other, route: "POST /proposals/\(proposal)/resolve",
          body: ["decision": .string("reject")]))
    }
  }

  /// So many the Mac takes on one sheet.
  static let atOnce = 20

  /// Each skill is signed at the digest that this page shows, so another text of it is another question.
  func turn(_ skills: [ExtensionSkill], on: Bool) async {
    guard !skills.isEmpty else { return }
    let items = skills.prefix(Self.atOnce).map { skill in
      JSONValue.object([
        "kind": .string("thing_setting"), "key": .string(skill.key),
        "value": .object([
          "enabled": .bool(on), "digest": .string(skill.digest), "scripts": .object([:]),
          "bots": .array([]),
        ]),
      ])
    }
    await attempt {
      let answer = try await self.workspace.stage(items)
      guard answer.inForce != true else { return }
      await self.stage.perform(.sign(.owner(OwnerAsk.policy(answer))), card: nil)
    }
  }

  // MARK: What needs no signature

  /// The connections go first, so that one that does not leaves the plug-in here, with the word why.
  func remove(_ id: String, disconnecting connections: [ExtensionConnection] = []) async {
    await attempt {
      for one in connections {
        try await self.workspace.now(Mutation(kind: .other, route: "DELETE /accounts/\(one.id)"))
      }
      try await self.workspace.now(Mutation(kind: .other, route: "DELETE /extensions/\(id)"))
    }
  }

  /// Asks for a version by an import, as a new plug-in comes, and then for the signature.
  func bring(_ source: JSONValue) async {
    await attempt {
      let work = PlugInImport(self.workspace, pause: min(self.pause, .milliseconds(500)))
      let looking = Task { try await work.run(source) }
      self.looking = looking
      defer { self.looking = nil }
      let report = try await looking.value
      await self.read()
      guard case .plugIn(_, let proposal?) = report,
        let asked = try await self.workspace.suggestion(proposal), !looking.isCancelled
      else { return }
      await self.stage.perform(.sign(.owner(asked.yes)), card: nil)
    }
  }

  /// The page is gone, so no sheet may come up for it any more.
  func leave() { looking?.cancel() }

  private func attempt(_ work: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do { try await work() } catch is CancellationError {} catch {
      problem = PlugInWords.problem(error)
    }
    await read()
  }
}
