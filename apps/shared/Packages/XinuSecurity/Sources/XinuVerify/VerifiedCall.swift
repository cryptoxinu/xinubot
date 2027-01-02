import Foundation
import XinuProtocol

/// The sheet of one call to a business (R-643). It is signed whole, as it stands on the card. `verify` is the only way to
/// make one, and it holds what is shown beside the sheet to what the sheet says.
public struct VerifiedCall: Sendable, Equatable {
  public let sheet: CallSheet
  /// What is another now than on the sheet that was signed before. The Mac says so, and it is not signed.
  public let changes: [String]
  /// What was paid before this sheet. Its price does not hold it.
  public let lookUps: CallLookUps

  fileprivate init(_ sheet: CallSheet, changes: [String], lookUps: CallLookUps) {
    (self.sheet, self.changes, self.lookUps) = (sheet, changes, lookUps)
  }

  /// "+13125550142" as people write it there. Whatever is no such number stays as it is.
  public static func inWriting(_ number: String) -> String {
    guard number.wholeMatch(of: /\+1[0-9]{10}/) != nil else { return number }
    let digits = number.dropFirst(2)
    return "(\(digits.prefix(3))) \(digits.dropFirst(3).prefix(3))-\(digits.suffix(4))"
  }
}

public func verify(call card: CardRecord) throws(VerifyError) -> VerifiedCall {
  guard case .call(let body) = card.body, body.step == .sheet, let sheet = body.sheet else {
    throw .notASheet
  }
  guard card.createdBy == .engine else { throw .wrongCreator }
  guard sheet.actionId == body.callId, sheet.business == body.business,
    sheet.number == body.number, sheet.asks == body.asks, !sheet.facts.calledSidePays,
    opens(sheet)
  else { throw .sheetMismatch }
  return VerifiedCall(sheet, changes: body.changes ?? [], lookUps: body.lookUps)
}

/// Whoever is called hears early for whom it is, the number that was proved, and that notes are taken (R-697).
private func opens(_ sheet: CallSheet) -> Bool {
  let number = VerifiedCall.inWriting(sheet.callback.number)
  let end = ", my number is \(number). I'm taking notes while we talk."
  guard sheet.opening.hasPrefix("Hi, "), sheet.opening.hasSuffix(end) else { return false }
  let parts = sheet.opening.dropLast(end.count).split(separator: " The name is ")
  return parts.count > 1 && parts[0].last.map { ".?!".contains($0) } == true
}
