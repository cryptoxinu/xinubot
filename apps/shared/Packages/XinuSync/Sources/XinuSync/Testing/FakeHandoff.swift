#if DEBUG
  import Foundation
  import XinuProtocol

  /// What is given to Messages, or to X's own page, on one device of the owner (L13, rule 36; L44, rule 15).
  extension FakeDaemon {
    /// Nil when the answer has nothing to do with that. While one device has the text open, nothing else is taken.
    func byHand(
      _ card: CardRecord, _ draft: DraftCard, _ answer: JSONObject, _ device: DeviceId
    ) throws -> Data? {
      guard case .string(let action)? = answer["action"] else { return nil }
      if let handoff = draft.handoff, draft.state == .handedOff {
        guard answer["handoffId"] == .string(handoff.id),
          ["reported_sent", "not_sent"].contains(action)
        else { throw isOpen(handoff) }
        let isSent = action == "reported_sent"
        let at = now().millis
        update(card.id) {
          guard case .draft(var draft) = $0.body else { return }
          draft.state = isSent ? .sent : .open
          draft.handoff = nil
          $0.body = .draft(draft)
          if isSent { ($0.state, $0.resolvedBy, $0.resolvedAt) = (.resolved, device, at) }
        }
        return Data("{}".utf8)
      }
      switch action {
      case "reported_sent", "not_sent": throw refusal(.conflict)
      case "handoff": break
      default: return nil
      }
      let given: (participants: [String], url: String?)
      switch (draft.byHand, draft.target) {
      case (.messages?, .text(let target)): given = (target.participants, nil)
      case (.x?, .x(let target)):
        if draft.x?.mustLook == true { throw mustLook() }
        given = ([], Self.pageOfX(target, draft.text))
      default: throw refusal(.unsupported)
      }
      guard answer["rev"] == .integer(Int64(draft.rev)) else { throw refusal(.conflict) }
      let handoff = Handoff(id: id("hnd"), deviceId: device, state: .open, at: now().millis)
      update(card.id) {
        guard case .draft(var draft) = $0.body else { return }
        (draft.state, draft.handoff) = (.handedOff, handoff)
        $0.body = .draft(draft)
      }
      return try json(
        HandoffAnswer(
          id: handoff.id, participants: given.participants, text: draft.text, url: given.url))
    }

    /// As `pageOf` in `daemon/src/connectors/x/hand-off.ts`.
    private static func pageOfX(_ target: XTarget, _ text: String) -> String? {
      var fields = [URLQueryItem(name: "text", value: text)]
      if let post = target.replyTo { fields.append(.init(name: "in_reply_to", value: post.postId)) }
      var page = "post"
      if let name = target.byHand?.follow {
        (page, fields) = ("follow", [.init(name: "screen_name", value: name)])
      } else if let post = target.byHand?.like {
        (page, fields) = ("like", [.init(name: "tweet_id", value: post)])
      }
      return URL(string: "https://x.com/intent/\(page)")?.appending(queryItems: fields)
        .absoluteString
    }

    private func mustLook() -> Refusal { refusal(.policyBlocked, ["why": .string("x_must_look")]) }

    /// `POST /accounts/{id}/x-looked`: what is to be looked at, and with `right` the owner's word about it.
    func looked(at account: String, _ asked: XLookedRequest, by device: DeviceId) throws -> Data {
      let waiting = cards.filter {
        guard case .draft(let draft) = $0.body, case .x(let target) = draft.target else {
          return false
        }
        return $0.state == .open && target.account == account
      }
      let reviewId = "review-\(account)-\(epoch)"
      var answer = XLookedAnswer(
        epoch: epoch, looked: reviewedX[account] == epoch, posts: newestOnX,
        why: newestOnX == nil ? "Open X and look at your newest posts there." : nil,
        drafts: waiting.compactMap { [now] in
          guard case .draft(let draft) = $0.body, case .x(let target) = draft.target,
            target.byHand == nil
          else { return nil }
          return XOpenDraft(
            draftId: draft.draftId, rev: draft.rev, text: draft.text, at: now().millis,
            replyTo: target.replyTo, edits: target.edits,
            newPost: target.replyTo == nil && target.edits == nil ? true : nil)
        }, url: "https://x.com/", reviewId: reviewId)
      guard let right = asked.right else { return try json(answer) }
      guard right.epoch == epoch else { throw refusal(.staleEpoch) }
      guard !answer.looked, right.reviewId == reviewId else { throw refusal(.conflict) }
      let revs = right.revs ?? []
      guard revs.count == right.there.count, Set(right.there).count == right.there.count else {
        throw refusal(.conflict)
      }
      for (id, rev) in zip(right.there, revs) {
        guard answer.drafts.contains(where: { $0.draftId == id && $0.rev == rev }) else {
          throw refusal(.conflict)
        }
      }
      let at = now().millis
      for card in waiting {
        update(card.id) {
          guard case .draft(var draft) = $0.body else { return }
          draft.x?.mustLook = nil
          if right.there.contains(draft.draftId) {
            draft.state = .sent
            ($0.state, $0.resolvedBy, $0.resolvedAt) = (.resolved, device, at)
          }
          $0.body = .draft(draft)
        }
      }
      reviewedX[account] = epoch
      (answer.looked, answer.drafts) = (true, [])
      return try json(answer)
    }

    /// Whoever wants to send it meanwhile is told which device has it.
    func requireNotOpen(_ id: DraftId) throws {
      for case .draft(let draft) in cards.map(\.body)
      where draft.draftId == id && draft.state == .handedOff {
        if let handoff = draft.handoff { throw isOpen(handoff) }
      }
    }

    private func isOpen(_ handoff: Handoff) -> Refusal {
      refusal(
        .conflict,
        [
          "handoff": .object([
            "id": .string(handoff.id), "deviceId": .string(handoff.deviceId),
          ])
        ])
    }
  }
#endif
