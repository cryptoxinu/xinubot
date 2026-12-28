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

  func remove(_ id: String) async {
    await attempt {
      try await self.workspace.now(Mutation(kind: .other, route: "DELETE /extensions/\(id)"))
    }
  }

  /// Asks for a version by an import, as a new plug-in comes, and then for the signature.
  func bring(_ source: JSONValue) async {
    await attempt {
      let report = try await PlugInImport(self.workspace, pause: self.pause).run(source)
      await self.read()
      guard case .plugIn(_, let proposal?) = report,
        let asked = try await self.workspace.suggestion(proposal)
      else { return }
      await self.stage.perform(.sign(.owner(asked.yes)), card: nil)
    }
  }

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

/// One import of a plug-in, from the request to its end. A connection that goes away meanwhile stops nothing on the Mac.
@MainActor
struct PlugInImport {
  enum Report: Equatable {
    /// `proposal`: what waits for the signature.
    case plugIn(id: String, proposal: ProposalId?)
    case catalogue(PlugInCatalogue)
  }

  let workspace: Workspace
  let pause: Duration

  init(_ workspace: Workspace, pause: Duration) {
    self.workspace = workspace
    self.pause = pause
  }

  /// `began`: is told the name of the import, with which it can be stopped.
  func run(_ source: JSONValue, began: (String) -> Void = { _ in }) async throws -> Report {
    let started = try await workspace.now(
      Mutation(
        kind: .other, route: "POST /imports",
        body: ["kind": .string("extension"), "input": .object(["source": source])]),
      reading: ImportStarted.self)
    began(started.importId)
    while true {
      do {
        let now: ImportAnswer = try await workspace.load("/imports/\(started.importId)")
        if now.state == .ready { return try Report(now.report) }
        if now.state == .failed { throw PlugInFailure(now.report) }
      } catch let error where error is TransportError || !workspace.link.isLive {
        if error is PlugInFailure { throw error }
        try Task.checkCancellation()
      }
      try await Task.sleep(for: pause)
    }
  }
}

extension PlugInImport.Report {
  init(_ report: JSONValue) throws {
    guard case .object(let fields) = report else { throw DaemonError.unreadable }
    if let list = fields["catalogue"] {
      self = .catalogue(try list.read(PlugInCatalogue.self))
    } else if case .string(let id)? = fields["id"] {
      let proposal: ProposalId? =
        if case .string(let asked)? = fields["proposalId"] { asked } else { nil }
      self = .plugIn(id: id, proposal: proposal)
    } else {
      throw DaemonError.unreadable
    }
  }
}

/// What a list of plug-ins offers. Nothing of it is here yet.
struct PlugInCatalogue: Codable, Equatable, Sendable {
  struct Entry: Codable, Equatable, Sendable {
    let name: String
    let description: String
    let version: String?
    let state: String
    /// What the daemon says of it, for the owner.
    let text: String

    var isImportable: Bool { state == "can_import" }
  }
  let name: String
  let entries: [Entry]
}

/// Why the Mac did not take it, in its own sentence.
struct PlugInFailure: Error, Equatable {
  let message: String?

  init(_ report: JSONValue) {
    if case .object(let fields) = report, case .string(let message)? = fields["message"] {
      self.message = message
    } else {
      message = nil
    }
  }
}
