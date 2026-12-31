import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuVerify

private let end = 1_800_086_400_000

private func record(_ change: (inout ErrandRecord) -> Void = { _ in }) -> ErrandRecord {
  var record = ErrandRecord(
    errandId: "ern_1", rev: 1,
    instruction: ErrandInstruction(
      errandId: "ern_1", site: "https://apply.example", address: "https://apply.example/a",
      purpose: "Apply", device: "dev_1", at: end - 86_400_000),
    formDigest: sha256Hex("form"), receives: ["https://apply.example"],
    scripts: ErrandScripts(count: 0, origins: []),
    lines: [
      ErrandLine(
        field: "f1", page: 1, label: "Firm", shown: "Lake Ferries",
        source: .owner(ErrandFromOwner(field: "f1", digest: sha256Hex("Lake Ferries"))),
        held: false, digest: sha256Hex("Lake Ferries"))
    ], consents: [], later: ErrandLater(known: true, files: [], pages: 0),
    releases: ErrandReleaseCount(steps: 0, submit: true), obligation: .none, puzzle: false,
    limit: ErrandLimit(microUsd: 500_000, until: end))
  change(&record)
  return record
}

private func term(_ operation: String, _ digest: String, at index: Int) -> MandateTerm {
  let submits = operation == "submit" ? 1 : 0
  return MandateTerm(
    grant: GrantBody(
      grantId: "grt_\(index)", tool: "errand", operation: operation,
      subject: .errand(ErrandSubject(digest: digest)), binding: 0, bot: "sage", space: "personal",
      coversTainted: true, coversDisclosure: false, scope: .standing, issuedAt: 1,
      notAfter: end, epoch: 4, mandateId: "man_1",
      errand: GrantErrand(digest: digest, notAfter: end, submits: submits), deviceId: "",
      nonce: ""), switches: [.tainted])
}

private func card(
  _ shown: ErrandRecord, signed: ErrandRecord? = nil, by creator: CardFields.CreatedBy = .engine,
  operations: [String] = ["fill", "operate", "submit"],
  change: (inout MandateOffer) -> Void = { _ in }
) throws -> CardRecord {
  let digest = sha256Hex(try canonicalJson(signed ?? shown))
  let terms = operations.enumerated().map { term($1, digest, at: $0) }
  var offer = MandateOffer(
    pendingId: "prp_1", why: .new, baseRevision: 0,
    sheet: MandateBody(
      expiresAt: end, epoch: 4, deviceId: "", nonce: "", pendingId: "prp_1", mandateId: "man_1",
      version: 1, baseRevision: 0, bot: "sage", space: "personal", everyday: true,
      purpose: "What Sage may do", purposeBy: .owner, grants: terms.map { _ in "" },
      reach: MandateReach(uses: [], reads: [], writes: [], tools: [], forms: [], diskMb: 0),
      balance: MandateBalance(modelDayMicro: 1, modelMonthMicro: 2), report: .brief, awayDays: 3,
      notAfter: end),
    terms: terms, changes: [], bounds: [])
  change(&offer)
  return CardRecord(
    id: "crd_1", threadId: "thr_1", state: .open, createdBy: creator,
    body: .errand(
      ErrandCard(
        errandId: "ern_1", step: .sheet, site: "https://apply.example",
        address: "https://apply.example/a", purpose: "Apply", record: shown, offer: offer,
        gaps: [], releases: [], earlier: [])))
}

/// What is read on the sheet of a form is what its permission names (R-616).
@Suite struct VerifyErrand {
  @Test func acceptsTheRecordThatItsPermissionNames() throws {
    let errand = try verify(errand: card(record()))
    #expect(errand.record == record() && errand.sends)
    #expect(try !verify(errand: card(record(), operations: ["fill", "operate"])).sends)
    let steps = record { $0.releases.steps = 2 }
    #expect(try verify(errand: card(steps, operations: ["fill", "step"])).offer.fresh.count == 2)
  }

  @Test func aPermissionToWriteIsForAChatAlone() throws {
    let chat = record {
      $0.instruction.purpose = "Support chat: my money back"
      $0.releases.submit = false
    }
    let errand = try verify(errand: card(chat, operations: ["fill", "operate", "say"]))
    #expect(!errand.sends && errand.writes && errand.offer.fresh.count == 3)
    let form = record { $0.releases.submit = false }
    #expect(throws: VerifyError.sheetMismatch) {
      try verify(errand: card(form, operations: ["fill", "say"]))
    }
    #expect(throws: VerifyError.sheetMismatch) {
      try verify(errand: card(chat, operations: ["say"]) { $0.terms[0].grant.errand?.submits = 1 })
    }
  }

  @Test func refusesLinesThatAreNotTheSignedOnes() throws {
    let changes: [(inout ErrandRecord) -> Void] = [
      { $0.lines[0].shown = "Another firm" }, { $0.lines[0].label = "Owner" }, { $0.lines = [] },
      { $0.receives.append("https://other.example") }, { $0.releases.steps = 1 },
      { $0.instruction.address = "https://apply.example/b" }, { $0.rev = 2 },
      { $0.limit.microUsd = 1 }, { $0.puzzle = true },
      { $0.consents = [ErrandConsent(field: "f2", label: "Terms")] },
      { $0.carries = ErrandCarries(to: ["POST https://apply.example/b"], names: []) },
      { $0.money = ErrandMoney(said: ["A fee of 5 EUR"], count: 1, digest: sha256Hex("m")) },
    ]
    for (index, change) in changes.enumerated() {
      #expect(throws: VerifyError.sheetMismatch, "\(index)") {
        try verify(errand: card(record(change), signed: record()))
      }
    }
  }

  @Test func refusesAPermissionThatDoesMoreThanTheRecordSays() throws {
    let kept = record { $0.releases.submit = false }
    #expect(throws: VerifyError.sheetMismatch) { try verify(errand: card(kept)) }
    let paid = record { $0.obligation = .payment }
    #expect(throws: VerifyError.sheetMismatch) { try verify(errand: card(paid)) }
    #expect(throws: VerifyError.sheetMismatch) {
      try verify(errand: card(record(), operations: ["fill", "step"]))
    }
    let changes: [(inout MandateOffer) -> Void] = [
      { $0.terms[0].grant.errand?.submits = 1 }, { $0.terms[2].grant.errand?.submits = 2 },
      { $0.terms[0].grant.errand?.notAfter += 1 }, { $0.terms[0].grant.errand = nil },
      { $0.terms[0].grant.tool = "browser" }, { $0.terms[0].grant.operation = "act" },
      { $0.terms[0].grant.subject = .site(SiteSubject(origin: "https://apply.example")) },
      { $0.terms[0].grant.errand?.digest = sha256Hex("x") },
    ]
    for (index, change) in changes.enumerated() {
      #expect(throws: VerifyError.sheetMismatch, "\(index)") {
        try verify(errand: card(record(), change: change))
      }
    }
  }

  @Test func refusesACardOfSomebodyElse() throws {
    #expect(throws: VerifyError.wrongCreator) { try verify(errand: card(record(), by: .bot)) }
    let other = record { $0.instruction.errandId = "ern_2" }
    #expect(throws: VerifyError.sheetMismatch) { try verify(errand: card(other)) }
  }
}
