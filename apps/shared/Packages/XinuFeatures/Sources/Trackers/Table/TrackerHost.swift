import Foundation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The part of the open app that a table needs.
@MainActor protocol TrackerHost: AnyObject, Sendable {
  var link: LinkState { get }
  /// Goes up when something was deleted for good. Rows that were read before may still hold it.
  var purges: Int { get }
  /// Something may have been deleted for good that this device does not know of yet.
  var isUnsure: Bool { get }
  /// So often changes went by of which no event came.
  var jumps: Int { get }
  /// Whether what was read at this count of removals can still be shown.
  func isClean(_ purges: Int) -> Bool
  /// Goes up with every change of a row, whoever made it: by the space and the name of the tracker.
  var trackerNews: [String: Int] { get }
  /// Goes up when something began to wait for the owner's yes, or was decided.
  var proposalNews: Int { get }
  func storedList(_ name: String) async -> ListCopy?
  func listKeeper(_ name: String) async -> ListKeeper?
  func readList<List: Codable & Sendable>(
    _ name: String, at: Millis, _ read: @MainActor () async throws -> List
  ) async throws -> ListRead<List>
  func read(_ path: String) async throws -> Data
  func now(_ mutation: Mutation) async throws -> JSONValue
  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer
  func openProposals() async throws -> [ProposalRecord]
  func answer(_ proposal: ProposalId, _ answer: ProposalAnswer) async throws -> ProposalOutcome
}

extension Workspace: TrackerHost {
  var trackerNews: [String: Int] { news.records }
  var proposalNews: Int { news.rules }
}

/// What this device keeps of one tracker for the next start of the app. Nothing in it: the tracker is gone.
struct TrackerKept: Codable, Sendable {
  var page: TrackerPage?
  var views: [String: TrackerCopy.Seen] = [:]
  var people: [String: String] = [:]

  /// One row that is another one by now, or none.
  enum Change: Sendable {
    case put(TrackerRow)
    case remove(RecordId)
  }

  /// It was read when the rest of it was. Nil: nothing in it has to change, or an earlier version of the app wrote it.
  @concurrent nonisolated static func corrected(_ stored: ListCopy, _ change: Change) async
    -> ListCopy?
  {
    guard var kept = stored.read(as: TrackerKept.self) else { return nil }
    let isOther =
      switch change {
      case .put(let row): kept.page?.put(row)
      case .remove(let id): kept.page?.remove(id)
      }
    guard isOther == true else { return nil }
    return await ListCopy.written(kept, readAt: stored.readAt)
  }
}

extension TrackerPage {
  /// The row as the daemon has it by now. False: it is not here, or a newer one is.
  mutating func put(_ row: TrackerRow) -> Bool {
    guard let place = rows.firstIndex(where: { $0.id == row.id }), rows[place].rev < row.rev else {
      return false
    }
    rows[place] = row
    return true
  }

  mutating func remove(_ id: RecordId) -> Bool {
    guard let place = rows.firstIndex(where: { $0.id == id }) else { return false }
    rows.remove(at: place)
    total -= 1
    return true
  }
}
