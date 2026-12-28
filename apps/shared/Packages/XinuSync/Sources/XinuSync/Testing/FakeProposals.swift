#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// Suggestions that wait in the list alone, as `daemon/src/bots/proposals.ts` keeps them.
  extension FakeDaemon {
    static let proposalsOnAPage = 50

    public func suggest(_ proposal: ProposalRecord, against known: String? = nil) {
      suggestions.append(proposal)
      believed[proposal.id] = known
      append(.proposalCreated(ProposalChanged(proposal: proposal)), in: nil)
    }

    func suggested(_ query: (String) -> String?) throws -> Data {
      let (after, state) = (query("after") ?? "", query("state"))
      let all =
        (suggestions + [newBots.waiting].compactMap(\.self) + shippedOffers + imports.waiting
        + imports.wholes + plugIns.waiting)
        .filter {
          $0.id > after && (state == nil || $0.state.rawValue == state)
        }.sorted { $0.id < $1.id }
      let page = Array(all.prefix(Self.proposalsOnAPage))
      return try json(
        ProposalsPage(proposals: page, next: all.count > page.count ? page.last?.id : nil))
    }

    /// For one that no card shows. Nil when there is none.
    func answer(
      proposal id: ProposalId, _ fields: JSONObject, by device: DeviceId
    ) throws -> Data? {
      guard let place = suggestions.firstIndex(where: { $0.id == id }) else { return nil }
      let proposal = suggestions[place]
      guard proposal.state == .open else { throw refusal(.conflict) }
      let keeps = fields["decision"] == .string("accept")
      if keeps {
        let replaces = fields["confirmReplace"] == .bool(true)
        if signedProposals.contains(id) {
          guard case .proposal(let signed) = try owner(fields, [.proposal], device),
            signed.proposalId == id, signed.diffDigest == sha256Hex(proposal.diff),
            signed.confirmReplace == replaces
          else { throw refusal(.approvalMismatch) }
        }
        if let known = believed[id], !replaces {
          throw refusal(
            .conflict, ["reason": .string("contradicts"), "known": .string(known)])
        }
      }
      suggestions[place].state = keeps ? .accepted : .rejected
      suggestions[place].decidedBy = device
      suggestionAnswers.append(fields)
      append(.proposalResolved(ProposalChanged(proposal: suggestions[place])), in: nil)
      return try json(["proposal": suggestions[place]])
    }
  }
#endif
