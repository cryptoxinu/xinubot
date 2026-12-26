import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore

/// What was changed in one row of a tracker, as the daemon tells it when the page opens and after an undo.
@MainActor @Observable
final class RecordChangesModel {
  let record: RecordId
  private(set) var history: RecordHistoryAnswer?
  /// Why there is nothing to show, in one sentence.
  private(set) var problem: String?
  private(set) var isBusy = false
  @ObservationIgnored private let stage: Stage

  init(record: RecordId, stage: Stage) {
    self.record = record
    self.stage = stage
  }

  func read() async {
    do {
      history = try await stage.host.history(of: record, after: nil)
      problem = nil
    } catch is CancellationError {} catch {
      if history == nil {
        problem = Words.problem(error)
      } else {
        stage.problem = Words.problem(error)
      }
    }
  }

  /// The older ones, below those that are shown.
  func readMore() async {
    guard let next = history?.next, !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      let older = try await stage.host.history(of: record, after: next)
      // An undo in between has read the first page anew.
      guard history?.next == next else { return }
      history?.revisions += older.revisions
      history?.next = older.next
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }

  /// The device key is enough: it takes back what is in a table of the owner's own.
  /// `all`: with every other row that the same change wrote.
  func undo(_ rev: Int, all: Bool = false) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    var body: JSONObject = ["rev": .integer(Int64(rev))]
    if all { body["all"] = .bool(true) }
    do {
      _ = try await stage.host.now(
        Mutation(kind: .other, route: "POST /records/\(record)/undo", body: body))
    } catch { stage.problem = Words.problem(error) }
    // Also after a refusal: another device may have been faster.
    await read()
  }

  /// Closes the page and shows the talk in which it was said.
  func open(_ thread: ThreadId) {
    stage.surface = nil
    stage.opened = nil
    stage.talk = thread
  }
}
