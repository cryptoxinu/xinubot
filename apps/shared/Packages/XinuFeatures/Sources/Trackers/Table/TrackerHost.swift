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
}
