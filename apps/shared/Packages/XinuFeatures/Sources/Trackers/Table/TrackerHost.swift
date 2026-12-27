import Foundation
import XinuProtocol
import XinuStore
import XinuSync

/// The part of the open app that a table needs.
@MainActor protocol TrackerHost: AnyObject, Sendable {
  var link: LinkState { get }
  /// Goes up when something was deleted for good. Rows that were read before may still hold it.
  var trackerPurges: Int { get }
  func read(_ path: String) async throws -> Data
  func now(_ mutation: Mutation) async throws -> JSONValue
  func history(of record: RecordId, after: Int?) async throws -> RecordHistoryAnswer
}

extension Workspace: TrackerHost {
  var trackerPurges: Int { news.library.purges }
}
