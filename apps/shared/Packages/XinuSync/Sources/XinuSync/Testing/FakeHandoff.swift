#if DEBUG
  import Foundation
  import XinuProtocol

  /// A text that is given to Messages on one device of the owner (L13, rule 36).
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
      guard draft.byHand == .messages, case .text(let target) = draft.target else {
        throw refusal(.unsupported)
      }
      guard answer["rev"] == .integer(Int64(draft.rev)) else { throw refusal(.conflict) }
      let handoff = Handoff(id: id("hnd"), deviceId: device, state: .open, at: now().millis)
      update(card.id) {
        guard case .draft(var draft) = $0.body else { return }
        (draft.state, draft.handoff) = (.handedOff, handoff)
        $0.body = .draft(draft)
      }
      return try json(
        HandoffAnswer(id: handoff.id, participants: target.participants, text: draft.text))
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
