import Foundation
import XinuProtocol
import XinuSigning

/// A sheet of what a bot may do alone, with every term on it, as it would be signed (R-153). `verify` is the only way to
/// make one: the terms that stay are those whose digests stand on the sheet, and no term is of another sheet.
public struct VerifiedOffer: Sendable, Equatable, Identifiable {
  public let offer: MandateOffer

  fileprivate init(_ offer: MandateOffer) { self.offer = offer }

  public var id: String { offer.pendingId }
  public var sheet: MandateBody { offer.sheet }
  /// What is signed now.
  public var fresh: [MandateTerm] { offer.terms.filter { $0.digest == nil } }
  /// What was signed before and stays as it is.
  public var staying: [MandateTerm] { offer.terms.filter { $0.digest != nil } }

  /// The new terms were asked for here, so their numbers can still be changed. What is signed again keeps its own.
  public var takesNumbers: Bool { [.new, .fromNowOn, .more, .number].contains(offer.why) }

  /// Nobody counts what a server is told, so such a term has no number.
  public func takesNumber(on term: MandateTerm) -> Bool {
    takesNumbers && term.grant.operation != "disclose"
  }

  /// The same sheet with another number a day on one new term, as the daemon is asked to draw it. What it does not name
  /// stays as it was drawn.
  public func draft(
    most number: Int, on term: MandateTerm, covering: [String: Set<GrantSwitch>]
  ) -> MandateDraft {
    MandateDraft(
      pendingId: id, bot: sheet.bot, space: sheet.space,
      add: fresh.map { other in
        let grant = other.grant
        let covers = covering[grant.grantId] ?? other.covered
        return TermDraft(
          tool: grant.tool, operation: grant.operation, subject: grant.subject,
          covers: grant.covers,
          perDay: grant.grantId == term.grant.grantId ? number : grant.perDay,
          sameText: grant.sameText, errand: grant.errand,
          coversTainted: covers.contains(.tainted) ? true : nil,
          coversDisclosure: covers.contains(.disclosure) ? true : nil,
          codeSource: grant.codeSource)
      })
  }

  /// What each new term covers as it is offered. The owner turns more on, or this off.
  public var covered: [String: Set<GrantSwitch>] {
    Dictionary(
      fresh.map { ($0.grant.grantId, $0.covered) }, uniquingKeysWith: { first, _ in first })
  }
}

extension MandateTerm {
  public var covered: Set<GrantSwitch> {
    Set(
      (grant.coversTainted ? [GrantSwitch.tainted] : [])
        + (grant.coversDisclosure ? [.disclosure] : []))
  }

  /// The term exactly as it would be signed. Nil when something is turned on that was not offered.
  public func grant(covering: Set<GrantSwitch>) -> GrantBody? {
    guard covering.isSubset(of: switches ?? []) else { return nil }
    var grant = grant
    grant.coversTainted = covering.contains(.tainted)
    grant.coversDisclosure = covering.contains(.disclosure)
    return grant
  }
}

public func verify(_ offer: MandateOffer) throws(VerifyError) -> VerifiedOffer {
  let sheet = offer.sheet
  let ids = Set(offer.terms.map(\.grant.grantId))
  guard sheet.pendingId == offer.pendingId, sheet.baseRevision == offer.baseRevision,
    !offer.terms.isEmpty, offer.terms.count == sheet.grants.count, ids.count == offer.terms.count
  else { throw .sheetMismatch }
  for (term, digest) in zip(offer.terms, sheet.grants) {
    let grant = term.grant
    guard grant.mandateId == sheet.mandateId, grant.bot == sheet.bot, grant.space == sheet.space,
      grant.scope == .standing, grant.runId == nil
    else { throw .sheetMismatch }
    if let signed = term.digest {
      // What is shown of a term that stays is what the owner signed then.
      guard signed == digest, (try? canonicalJson(grant)).map({ sha256Hex($0) }) == signed else {
        throw .sheetMismatch
      }
    } else {
      guard grant.epoch == sheet.epoch, term.covered.isSubset(of: term.switches ?? []) else {
        throw .sheetMismatch
      }
    }
  }
  return VerifiedOffer(offer)
}

/// The sheets of one card. One that does not hold what it says makes the whole card worth nothing.
public func verify(mandates card: CardRecord) throws(VerifyError) -> [VerifiedOffer] {
  guard case .mandate(let body) = card.body, !body.offers.isEmpty else { throw .notASheet }
  guard card.createdBy == .engine else { throw .wrongCreator }
  var all: [VerifiedOffer] = []
  for offer in body.offers { all.append(try verify(offer)) }
  guard Set(all.map(\.id)).count == all.count else { throw .sheetMismatch }
  return all
}
