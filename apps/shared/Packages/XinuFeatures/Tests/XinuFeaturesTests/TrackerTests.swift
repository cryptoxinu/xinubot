import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

/// What was changed in a row, with its one act (L24 rule 33), and the values that the owner takes one by one (rule 42).
@MainActor @Suite struct RecordChangesTests {
  private static let record = Samples.records[0]

  private func opened() async throws -> (Stage, RecordChangesModel) {
    let (_, workspace) = try await open(.tracker)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return (stage, RecordChangesModel(record: Self.record, stage: stage))
  }

  @Test func theListComesFromTheDaemonAndUndoGoesBackOneByOne() async throws {
    let (stage, model) = try await opened()
    await model.read()
    let original = try #require(model.history)
    #expect(original.revisions.map(\.rev) == [2, 1])
    #expect(original.canUndo == 2)
    let changed = try #require(original.revisions.first)
    let first = try #require(original.undoRequestRevision(for: changed))
    await model.undo(first)
    let history = try #require(model.history)
    #expect(history.revisions.map(\.change) == [.undone, .changed, .added])
    #expect(history.revisions[1].undone)
    #expect(history.revisions[0].changes.first?.now == "Contacted")
    #expect(history.rev == 3)
    #expect(history.revisions.first?.undoes == 2)
    #expect(history.canUndo == 1)
    #expect(history.undoRequestRevision(for: changed) == nil)
    let added = try #require(history.revisions.first { $0.rev == 1 })
    let second = try #require(history.undoRequestRevision(for: added))
    #expect(second == 3)
    await model.undo(second)
    let afterBoth = try #require(model.history)
    #expect(afterBoth.rev == 4)
    #expect(afterBoth.revisions.compactMap(\.undoes) == [1, 2])
    #expect(afterBoth.revisions.filter(\.undone).map(\.rev) == [2, 1])
    #expect(afterBoth.removed)
    #expect(afterBoth.canUndo == nil)
    #expect(stage.problem == nil)
  }

  @Test func sendingTheOlderTargetAsTheRowRevisionIsRefused() async throws {
    let (stage, model) = try await opened()
    await model.undo(2)
    let history = try #require(model.history)
    let target = try #require(history.canUndo)
    #expect(target == 1)
    #expect(stage.problem == nil)
    await model.undo(target)
    #expect(stage.problem != nil)
    #expect(model.history == history)
  }

  /// The daemon is asked for all rows of the change, and only when the owner chose that.
  @Test func allRowsOfAChangeGoBackTogether() async throws {
    let host = HarnessHost()
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = RecordChangesModel(record: Self.record, stage: stage)
    await model.undo(2)
    await model.undo(3, all: true)
    #expect(
      host.sentNow.map(\.body) == [
        ["rev": .integer(2)], ["rev": .integer(3), "all": .bool(true)],
      ])
  }

  /// Another device took it back first: it is said, and the list shows how it is now.
  @Test func anOldUndoIsRefusedAndTheListIsReadAnew() async throws {
    let (stage, model) = try await opened()
    await model.undo(1)
    #expect(stage.problem != nil)
    #expect(model.history?.revisions.map(\.rev) == [2, 1])
  }

  @Test func aSourceLeadsToTheTalk() async throws {
    let (stage, model) = try await opened()
    await model.read()
    let thread = try #require(model.history?.revisions.first?.evidence.first?.threadId)
    stage.surface = SurfaceRoute(surface: RecordChangesSurface.id)
    model.open(thread)
    #expect(stage.surface == nil)
    #expect(stage.talk == thread)
  }

  @Test func withoutTheMacItSaysSo() async {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let model = RecordChangesModel(record: Self.record, stage: stage)
    await model.read()
    #expect(model.history == nil)
    #expect(model.problem != nil)
    #expect(stage.problem == nil)
  }

  @Test func theRowsOfATableAreHandedOver() throws {
    guard case .table(let table) = Samples.pipeline else { throw WrongBody() }
    let rows = TableModule.records(table)
    #expect(rows.map(\.name) == ["Alder Partners", "Lantern Fund"])
    #expect(
      RecordWords.rows(RecordWords.parameters(rows))
        == rows.map { RecordRow(id: $0.id, name: $0.name) })
    let odd = RecordWords.rows(
      RecordWords.parameters([("rec_1", "Two\nlines here"), ("rec_2", "")]))
    #expect(odd.map(\.name) == ["Two lines here", ""])
    var short = table
    short.rows.removeLast()
    #expect(TableModule.records(short).isEmpty)
  }

  @Test func whatIsNotTickedIsLeftOut() throws {
    guard case .proposal(let card) = Samples.offered() else { throw WrongBody() }
    #expect(ProposalModule.actions(card, CardStatus()).map(\.id) == ["take_all", "take_none"])
    func sent(_ left: Set<String>) -> JSONObject? {
      guard case .now(let mutation, nil) = ProposalModule.take(card, but: left) else { return nil }
      #expect(mutation.route == "POST /proposals/\(card.proposalId)/resolve")
      return mutation.body
    }
    #expect(sent([]) == ["decision": .string("accept")])
    #expect(
      sent(["rec_1:stage", "no such line"])
        == ["decision": .string("accept"), "drop": .array([.string("rec_1:stage")])])
  }

  @Test func words() {
    #expect(RecordWords.field("next_step_due") == "Next step due")
    #expect(RecordWords.value("") == "empty")
  }
}
