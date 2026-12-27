import Foundation
import XinuProtocol
import XinuStore

/// What the owner says to a suggestion.
public struct ProposalAnswer: Sendable, Equatable {
  public var keeps: Bool
  /// The owner has seen what is believed now, and wants this in its place.
  public var replaces = false
  /// Where a fact belongs instead: "owner" or "space:personal".
  public var scope: String?
  /// The owner's own words in the place of the suggested ones.
  public var text: String?
  /// Of several things, those that the owner leaves out.
  public var drop: [String] = []
  /// Of a proposal about several rows, those that this answer is about. The others go on waiting. Empty: all of them.
  public var records: [RecordId] = []

  public init(keeps: Bool) { self.keeps = keeps }

  var body: JSONObject {
    var body: JSONObject = ["decision": .string(keeps ? "accept" : "reject")]
    if !records.isEmpty { body["records"] = .array(records.map(JSONValue.string)) }
    guard keeps else { return body }
    if replaces { body["confirmReplace"] = .bool(true) }
    if let scope { body["scope"] = .string(scope) }
    if let text { body["editedText"] = .string(text) }
    if !drop.isEmpty { body["drop"] = .array(drop.map(JSONValue.string)) }
    return body
  }
}

/// What came of it.
public enum ProposalOutcome: Sendable, Equatable {
  case done
  /// Part of it gives a bot more, and holds only after this change of the rules is signed too.
  case restWaits(ProposalId)
  /// It takes the owner's signature, and nothing was done.
  case needsSignature
  /// It stands against what is believed now, and nothing was done.
  case contradicts(known: String)
}

extension Workspace {
  /// All that wait for the owner's yes, also those that no talk shows. The oldest first.
  public func openProposals() async throws -> [ProposalRecord] {
    var all: [ProposalRecord] = []
    var next: String?
    repeat {
      let page: ProposalsPage = try await load(
        ReadPath.path("/proposals", ["state": "open", "after": next]))
      all += page.proposals
      next = page.next
    } while next != nil
    return all
  }

  public func answer(
    _ proposal: ProposalId, _ answer: ProposalAnswer
  ) async throws -> ProposalOutcome {
    do {
      let said = try await now(
        Mutation(
          kind: .other, route: "POST /proposals/\(proposal)/resolve", body: answer.body))
      if case .object(let fields) = said, case .string(let rest)? = fields["pendingId"] {
        return .restWaits(rest)
      }
      return .done
    } catch DaemonError.refused(let body) where body.code == .needsApproval {
      return .needsSignature
    } catch DaemonError.refused(let body) where body.code == .conflict {
      guard case .string(let known)? = body.details?["known"] else {
        throw DaemonError.refused(body)
      }
      return .contradicts(known: known)
    }
  }
}
