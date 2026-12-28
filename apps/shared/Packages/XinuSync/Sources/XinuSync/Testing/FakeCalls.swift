#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  extension FakeDaemon {
    /// Takes the signature for the sheet on the card and for no other, once. Nobody is called.
    func signCall(_ id: ActionId, _ fields: JSONObject, _ device: DeviceId) throws -> Data {
      guard case .call(let signed) = try owner(fields, [.call], device),
        signed.sheet.actionId == id
      else { throw refusal(.approvalMismatch) }
      for card in cards where card.state == .open {
        guard case .call(var call) = card.body, call.callId == id else { continue }
        guard call.step == .sheet else { throw refusal(.conflict) }
        guard call.sheet == signed.sheet else { throw refusal(.approvalMismatch) }
        call.step = .checking
        update(card.id) { [call] in $0.body = .call(call) }
        return try json(JSONObject())
      }
      throw refusal(.notFound)
    }
  }
#endif
