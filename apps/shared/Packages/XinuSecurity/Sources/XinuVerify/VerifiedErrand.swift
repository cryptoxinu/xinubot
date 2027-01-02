import Foundation
import XinuProtocol
import XinuSigning

/// The sheet of one form: every line that would be typed, and the permission for exactly these lines (R-616). The record
/// was hashed on this device and is what the permission names, so what is read is what is signed. `verify` is the only
/// way to make one.
public struct VerifiedErrand: Sendable, Equatable {
  public let record: ErrandRecord
  public let offer: VerifiedOffer

  fileprivate init(record: ErrandRecord, offer: VerifiedOffer) {
    (self.record, self.offer) = (record, offer)
  }

  /// The last press of the form is signed too. Without it the owner is asked once more before the form is sent.
  public var sends: Bool { offer.fresh.contains { $0.grant.errand?.submits == 1 } }

  /// It is a talk with a support desk, in which the bot words the messages while it goes on.
  public var writes: Bool { offer.fresh.contains { $0.grant.operation == "say" } }
}

public func verify(errand card: CardRecord) throws(VerifyError) -> VerifiedErrand {
  guard case .errand(let body) = card.body, let record = body.record, let drawn = body.offer else {
    throw .notASheet
  }
  guard card.createdBy == .engine else { throw .wrongCreator }
  guard record.errandId == body.errandId, record.instruction.errandId == body.errandId,
    let digest = (try? canonicalJson(record)).map({ sha256Hex($0) })
  else { throw .sheetMismatch }
  let offer = try verify(drawn)
  // Nothing else is signed with a form. What stood on the sheet of the bot before is shown as what stays.
  guard !offer.fresh.isEmpty, offer.fresh.allSatisfy({ allows($0.grant, digest, record) }) else {
    throw .sheetMismatch
  }
  return VerifiedErrand(record: record, offer: offer)
}

/// The permission is for this record and nothing beside it, and does no more than the record says.
private func allows(_ grant: GrantBody, _ digest: Sha256, _ record: ErrandRecord) -> Bool {
  guard grant.tool == "errand", case .errand(let subject) = grant.subject,
    let errand = grant.errand, subject.digest == digest, errand.digest == digest,
    errand.notAfter == record.limit.until
  else { return false }
  return switch grant.operation {
  case "fill", "operate": errand.submits == 0
  case "step": errand.submits == 0 && record.releases.steps > 0
  // Its messages are worded while the chat goes on, so the sheet has to say that it is one.
  case "say": errand.submits == 0 && record.instruction.purpose.hasPrefix("Support chat: ")
  case "submit": errand.submits == 1 && record.releases.submit && record.obligation == .none
  default: false
  }
}
