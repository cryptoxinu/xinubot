#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  extension FakePolicy {
    /// A signed sheet with its new terms is the one that was drawn, or narrower in its terms (`mandates/sheet.ts`).
    mutating func take(
      _ selection: MandateSelection, as offer: MandateOffer, by device: DeviceId, epoch: Int,
      at now: Millis
    ) throws -> MandateBody {
      let differs = Refusal(.approvalMismatch, "the signed sheet differs from the one shown")
      guard selection.pendingId == offer.pendingId,
        case .mandate(let sheet) = try owner(
          selection.sheet, [.mandate], by: device, epoch: epoch, at: now)
      else { throw differs }
      var plain = sheet
      (plain.deviceId, plain.nonce) = (offer.sheet.deviceId, offer.sheet.nonce)
      (plain.expiresAt, plain.grants) = (offer.sheet.expiresAt, offer.sheet.grants)
      guard plain == offer.sheet else { throw differs }
      var signed = selection.terms[...]
      let digests = try offer.terms.map { term in
        if let digest = term.digest { return digest }
        guard let authority = signed.popFirst(), authority.keyId == selection.sheet.keyId else {
          throw differs
        }
        try take(authority, as: term.grant, covers: term.switches ?? [], by: device, at: now)
        return sha256Hex(authority.body)
      }
      guard signed.isEmpty, digests == sheet.grants else { throw differs }
      return sheet
    }
  }

  extension MandateOffer {
    /// As `mandates/stage.ts` draws an edit: what it does not name stays, and a term that differs has a new name.
    func redrawn(_ draft: MandateDraft) throws -> MandateOffer {
      guard draft.bot == sheet.bot, draft.space == sheet.space else {
        throw Refusal(.invalidArgument, "a sheet stays with its bot and its space")
      }
      var new = self
      for index in terms.indices where terms[index].digest == nil {
        var grant = terms[index].grant
        guard
          let wish = draft.add?.first(where: {
            $0.tool == grant.tool && $0.operation == grant.operation && $0.subject == grant.subject
          })
        else { throw Refusal(.invalidArgument, "the term is missing") }
        grant.perDay = wish.perDay ?? grant.perDay
        grant.coversTainted = wish.coversTainted == true
        grant.coversDisclosure = wish.coversDisclosure == true
        if grant != terms[index].grant { grant.grantId += "a" }
        new.terms[index].grant = grant
      }
      return new
    }
  }

  extension MandateView {
    /// What the list says of a sheet that was just signed.
    public init(_ sheet: MandateBody, _ terms: [GrantBody], at now: Millis) {
      self.init(
        mandateId: sheet.mandateId, version: sheet.version, revision: sheet.baseRevision + 1,
        bot: sheet.bot, space: sheet.space, everyday: sheet.everyday, purpose: sheet.purpose,
        purposeBy: PurposeBy(rawValue: sheet.purposeBy.rawValue), source: sheet.source,
        state: .inForce, report: Report(rawValue: sheet.report.rawValue), awayDays: sheet.awayDays,
        issuedAt: now, notAfter: sheet.notAfter, reach: sheet.reach, balance: sheet.balance,
        terms: terms.map {
          MandateTermView(grant: $0, state: .inForce, uses: 0, usedToday: 0, leftToday: $0.perDay)
        },
        left: MandateLeft(
          dayMicro: sheet.balance.modelDayMicro, monthMicro: sheet.balance.modelMonthMicro,
          heldMicro: 0, decides: "mandate"))
    }
  }
#endif
