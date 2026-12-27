import Foundation
import Testing
import XinuProtocol
import XinuVerify

private func sheet(_ change: (inout CallSheet) -> Void = { _ in }) -> CallSheet {
  var sheet = CallSheet(
    actionId: "act_1", service: CallService(accountId: "acc_1", generation: 1),
    business: "Harbour Kitchen", number: "+13125550142", about: .table,
    facts: CallFacts(page: "https://harbour.example/contact", calledSidePays: false),
    callback: CallBack(number: "+13125550199", provedAt: 1),
    opening:
      "Hello, I am an automated assistant calling for Mara Quill. This call is not recorded. You can call back at (312) 555-0199.",
    asks: "A table for four", tells: [], mayAgree: [],
    hours: CallHours(zone: "America/Chicago", open: [], said: "Open every day"),
    mostSeconds: 300, mostMicro: 1_234_000, until: 1_800_000_000_000)
  change(&sheet)
  return sheet
}

private func card(
  _ sheet: CallSheet?, by creator: CardFields.CreatedBy = .engine,
  _ change: (inout CallCard) -> Void = { _ in }
) -> CardRecord {
  var call = CallCard(
    callId: "act_1", step: .sheet, business: "Harbour Kitchen", number: "+13125550142",
    site: "harbour.example", asks: "A table for four", sheet: sheet,
    lookUps: CallLookUps(count: 1, micro: 8_000))
  change(&call)
  return CardRecord(
    id: "crd_1", threadId: "thr_1", state: .open, createdBy: creator, body: .call(call))
}

/// What is read on the sheet of a call is the sheet that gets signed (R-643).
@Suite struct VerifyCall {
  @Test func acceptsTheSheetOfItsCard() throws {
    let call = try verify(call: card(sheet()) { $0.changes = ["The number is another"] })
    #expect(call.sheet == sheet() && call.lookUps.micro == 8_000)
    #expect(call.changes == ["The number is another"])
  }

  @Test func refusesACardThatSaysSomethingElse() {
    let changes: [(inout CallSheet) -> Void] = [
      { $0.actionId = "act_2" }, { $0.business = "Another house" }, { $0.number = "+13125550143" },
      { $0.asks = "A table for forty" }, { $0.facts.calledSidePays = true },
    ]
    for (index, change) in changes.enumerated() {
      #expect(throws: VerifyError.sheetMismatch, "\(index)") {
        try verify(call: card(sheet(change)))
      }
    }
  }

  /// Whoever is called hears that a machine speaks, that nothing is recorded, and the number that was proved.
  @Test func refusesOtherFirstSentences() {
    let changes: [(inout CallSheet) -> Void] = [
      { $0.opening = "Hello, this is Mara Quill." }, { $0.opening = "" },
      { $0.opening = $0.opening.replacing("This call is not recorded. ", with: "") },
      { $0.opening += " Please stay on the line." }, { $0.callback.number = "+13125550198" },
    ]
    for (index, change) in changes.enumerated() {
      #expect(throws: VerifyError.sheetMismatch, "\(index)") {
        try verify(call: card(sheet(change)))
      }
    }
  }

  @Test func refusesWhatIsNoSheetOfTheEngine() {
    #expect(throws: VerifyError.wrongCreator) { try verify(call: card(sheet(), by: .bot)) }
    #expect(throws: VerifyError.notASheet) { try verify(call: card(nil)) }
    for step in [CallStep.number, .code, .checking, .calling, .over, .unknown("new")] {
      #expect(throws: VerifyError.notASheet) {
        try verify(call: card(sheet()) { $0.step = step })
      }
    }
  }

  @Test func aNumberIsWrittenAsPeopleWriteItThere() {
    #expect(VerifiedCall.inWriting("+13125550142") == "(312) 555-0142")
    for other in ["+442079460958", "+1312555", "3125550142", ""] {
      #expect(VerifiedCall.inWriting(other) == other)
    }
  }
}
