import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore

/// What was changed in one row of a tracker, as the daemon tells it when the page opens and after an undo.
@MainActor @Observable
final class RecordChangesModel {
  let record: RecordId
  /// Why there is nothing to show, in one sentence.
  private(set) var problem: String?
  private(set) var isBusy = false
  /// So many rows of the change that was taken back were changed since, and stay as they are.
  private(set) var stayed = 0
  @ObservationIgnored private let stage: Stage
  private var held: Held?

  private struct Held {
    var history: RecordHistoryAnswer
    let purges: Int
  }

  init(record: RecordId, stage: Stage) {
    self.record = record
    self.stage = stage
  }

  /// Goes up when something was deleted for good, so that the page reads again.
  var purges: Int { stage.host.purges }

  /// Whether words from this count of removals can still be shown.
  func isClean(_ purges: Int) -> Bool { stage.host.isClean(purges) }

  /// What was read before something was deleted for good is not shown again: it may hold just that.
  var history: RecordHistoryAnswer? {
    guard let held, isClean(held.purges) else { return nil }
    return held.history
  }

  func read() async {
    while !Task.isCancelled {
      let purges = purges
      if held?.purges != purges { held = nil }
      do {
        let answer = try await stage.host.history(of: record, after: nil)
        // The answer left the Mac before the removal, so it is asked for again.
        guard purges == self.purges else { continue }
        held = Held(history: answer, purges: purges)
        problem = nil
      } catch is CancellationError {} catch {
        guard purges == self.purges else { continue }
        if history == nil {
          problem = Words.problem(error)
        } else {
          stage.problem = Words.problem(error)
        }
      }
      return
    }
  }

  /// The older ones, below those that are shown.
  func readMore() async {
    guard let next = history?.next, !isBusy else { return }
    let purges = purges
    isBusy = true
    defer { isBusy = false }
    do {
      let older = try await stage.host.history(of: record, after: next)
      // An undo in between has read the first page anew.
      guard purges == self.purges, held?.history.next == next else { return }
      held?.history.revisions += older.revisions
      held?.history.next = older.next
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
    stayed = 0
    do {
      let answer = try await stage.host.now(
        Mutation(kind: .other, route: "POST /records/\(record)/undo", body: body))
      // An older Mac answers without this number, and then nothing is said of it.
      if case .object(let written) = answer, case .integer(let left)? = written["left"] {
        stayed = Int(clamping: left)
      }
    } catch { stage.problem = Words.problem(error) }
    // Also after a refusal: another device may have been faster.
    await read()
  }

  /// Closes the page and shows the talk in which it was said.
  func open(_ thread: ThreadId) {
    stage.surface = nil
    stage.open(nil)
    stage.talk = thread
  }
}
