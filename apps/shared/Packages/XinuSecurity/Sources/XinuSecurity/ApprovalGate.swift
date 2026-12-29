import Foundation
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuVerify

public enum GateError: Error, Equatable {
  case expired
  /// The card was made before a restore.
  case otherEpoch
  case notOffered
  case noApprovalKey
}

/// The only caller of the approval key.
public struct ApprovalGate: Sendable {
  private let signer: (any ApprovalSigner)?
  private let deviceId: DeviceId
  private let epoch: Int
  private let now: @Sendable () -> Date
  private let rider: Rider?
  /// The look with which the app was opened. Nil where the owner has to look anew.
  private let look: (any KeptLook)?

  /// What the next signature takes along, so that the owner is asked once: the set-up of the vault (R-314). The prompt
  /// names it.
  public struct Rider: Sendable {
    let body: OwnerBody
    let words: String
    let taken: @Sendable (OwnerSigned) -> Void

    public init(
      _ body: OwnerBody, words: String, taken: @escaping @Sendable (OwnerSigned) -> Void
    ) {
      self.body = body
      self.words = words
      self.taken = taken
    }
  }

  public init(
    signer: (any ApprovalSigner)?, deviceId: DeviceId, epoch: Int, rider: Rider? = nil,
    look: (any KeptLook)? = nil, now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.rider = rider
    // What rides along is named in the prompt, so there has to be one.
    self.look = rider == nil ? look : nil
    self.signer = signer
    self.deviceId = deviceId
    self.epoch = epoch
    self.now = now
  }

  public var canSign: Bool { signer != nil }

  public struct Decided: Sendable {
    public let authority: SignedAuthority
    /// Of "for this task".
    public var grant: SignedAuthority?
    /// Of "from now on": the sheet with its new terms.
    public var selection: MandateSelection?
  }

  /// Signs one decision and, under the same Face ID, the grant or the sheet that was shown with it.
  public func decide(
    _ approval: VerifiedApproval, _ decision: ApprovalDecision, covering: Set<GrantSwitch>,
    despite: Bool, reason: String
  ) async throws -> Decided {
    guard covering.isSubset(of: approval.switches(for: decision)) else {
      throw GateError.notOffered
    }
    let body = try body(approval, decision, despite: despite)
    if let series = approval.series {
      guard decision == .once else { throw GateError.notOffered }
      let whole = SeriesApprovalBody(
        seriesId: series.id, members: series.parts.map(\.member),
        expiresAt: body.expiresAt, epoch: body.epoch, policyVersion: body.policyVersion,
        despite: body.despite, deviceId: body.deviceId, nonce: body.nonce)
      return Decided(authority: try await sign([.series(whole)], reason: reason)[0])
    }
    switch decision {
    case .task:
      guard let grant = approval.grant(for: .task, covering: covering) else {
        throw GateError.notOffered
      }
      let signed = try await sign([.approval(body), .grant(filled(grant))], reason: reason)
      return Decided(authority: signed[0], grant: signed[1])
    case .always:
      guard let sheet = approval.selection, let term = approval.term else {
        throw GateError.notOffered
      }
      var covers = sheet.covered
      covers[term.grant.grantId] = covering
      let bodies = try bodies(of: sheet, covering: covers)
      let signed = try await sign([.approval(body)] + bodies, reason: reason)
      return Decided(
        authority: signed[0], selection: Self.selection(of: sheet, signed.dropFirst()))
    default: return Decided(authority: try await sign([.approval(body)], reason: reason)[0])
    }
  }

  /// One use of the vault, under the gesture that has opened the item for it.
  public func allow(
    _ approval: VerifiedApproval, despite: Bool, with gesture: any OwnerGesture
  ) throws -> SignedAuthority {
    guard approval.vault != nil else { throw GateError.notOffered }
    let signed = SignedBody.approval(try body(approval, .once, despite: despite))
    let signatures = try gesture.sign([signed])
    guard signatures.count == 1 else { throw GateError.noApprovalKey }
    return SignedAuthority(
      kind: .approval, body: try signed.canonicalText(), keyId: gesture.keyId,
      signature: signatures[0])
  }

  private func body(
    _ approval: VerifiedApproval, _ decision: ApprovalDecision, despite: Bool
  ) throws -> ApprovalBody {
    guard let kind = ApprovalBody.Decision(rawValue: decision.rawValue),
      approval.choices.contains(decision)
    else { throw GateError.notOffered }
    guard approval.epoch == epoch else { throw GateError.otherEpoch }
    guard approval.expiresAt > now() else { throw GateError.expired }
    return ApprovalBody(
      actionId: approval.actionId, digest: approval.digest, decision: kind,
      expiresAt: approval.expiresAt.millis, epoch: epoch, policyVersion: approval.policyVersion,
      deviceId: deviceId, nonce: Wire.nonce(),
      despite: despite && !approval.earlier.isEmpty ? approval.earlier.map(\.id) : nil)
  }

  /// Signs every sheet of a card, each with its new terms, under one Face ID (L42c, rule 19).
  public func select(
    _ sheets: [VerifiedOffer], covering: [String: Set<GrantSwitch>], reason: String
  ) async throws -> [MandateSelection] {
    guard !sheets.isEmpty else { throw GateError.notOffered }
    let bodies = try sheets.map { try self.bodies(of: $0, covering: covering) }
    var signed = try await sign(bodies.flatMap(\.self), reason: reason)[...]
    return zip(sheets, bodies).map { sheet, own in
      defer { signed = signed.dropFirst(own.count) }
      return Self.selection(of: sheet, signed.prefix(own.count))
    }
  }

  /// The new terms and then the sheet, which names every term by its digest, in the order in which they were shown.
  private func bodies(
    of offer: VerifiedOffer, covering: [String: Set<GrantSwitch>]
  ) throws -> [SignedBody] {
    guard offer.sheet.epoch == epoch else { throw GateError.otherEpoch }
    var terms: [GrantBody] = []
    var sheet = offer.sheet
    sheet.grants = try offer.offer.terms.map { term in
      if let digest = term.digest { return digest }
      let covers = covering[term.grant.grantId] ?? term.covered
      guard let grant = term.grant(covering: covers) else { throw GateError.notOffered }
      let body = filled(grant)
      terms.append(body)
      return sha256Hex(try canonicalJson(body))
    }
    sheet.deviceId = deviceId
    sheet.nonce = Wire.nonce()
    sheet.expiresAt = now().addingTimeInterval(Self.sheetCounts).millis
    return terms.map { .grant($0) } + [.owner(.mandate(sheet))]
  }

  /// How long a signed sheet may take to the Mac.
  private static let sheetCounts: TimeInterval = 300

  private static func selection(
    of offer: VerifiedOffer, _ signed: ArraySlice<SignedAuthority>
  ) -> MandateSelection {
    let sheet = signed[signed.index(before: signed.endIndex)]
    return MandateSelection(
      pendingId: offer.id,
      sheet: OwnerSigned(body: sheet.body, keyId: sheet.keyId, signature: sheet.signature),
      terms: Array(signed.dropLast()))
  }

  /// Renews every grant of a renewal card under one Face ID.
  public func renew(_ grants: [GrantBody], reason: String) async throws -> [SignedAuthority] {
    guard !grants.isEmpty else { throw GateError.notOffered }
    guard grants.allSatisfy({ $0.epoch == epoch }) else { throw GateError.otherEpoch }
    return try await sign(grants.map { .grant(filled($0)) }, reason: reason)
  }

  /// Xinu Host takes this one order, never the key that opens the app.
  public func signText(_ order: TextWorkOrder) async throws -> SignedTextWork {
    guard order.epoch == epoch else { throw GateError.otherEpoch }
    let time = now().millis
    guard order.issuedAt >= 0, order.issuedAt <= time, order.expiresAt > time else {
      throw GateError.expired
    }
    let day = 86_400_000
    let duration = order.expiresAt - order.issuedAt
    switch order.scope {
    case .once:
      guard duration <= day else { throw GateError.expired }
      guard order.revision == 1, order.perRun == 1, order.perDay == 1,
        order.workDigest == sha256Hex(order.purpose)
      else { throw GateError.notOffered }
    case .routine:
      guard duration <= 180 * day else { throw GateError.expired }
    case .unknown: throw GateError.notOffered
    }
    guard order.v == 1, order.kind == "text_work", order.deviceId == deviceId,
      order.revision > 0, order.binding >= 0, order.perRun > 0, order.perDay >= order.perRun,
      order.epoch > 0, !order.participants.isEmpty, order.group == (order.participants.count > 1),
      Set(order.participants).count == order.participants.count,
      ([
        order.orderId, order.workId, order.messageId, order.bot, order.space, order.account,
        order.chat, order.purpose,
      ] + order.participants).allSatisfy({
        !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      }),
      [order.workDigest, order.exactSha256].compactMap({ $0 }).allSatisfy({
        $0.utf8.count == 64
          && $0.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
      })
    else { throw GateError.notOffered }
    let signed = try await sign([.textWork(order)], reason: "Allow texts for this order")[0]
    guard order.expiresAt > now().millis else { throw GateError.expired }
    return SignedTextWork(body: signed.body, keyId: signed.keyId, signature: signed.signature)
  }

  public func sign(_ body: OwnerBody, reason: String) async throws -> OwnerSigned {
    try await sign([body], reason: reason)[0]
  }

  /// Under a face that was asked for already, for what is made only after something was opened with it.
  public func sign(_ body: OwnerBody, with gesture: any OwnerGesture) throws -> OwnerSigned {
    let signed = SignedBody.owner(body)
    let signatures = try gesture.sign([signed])
    guard signatures.count == 1 else { throw GateError.noApprovalKey }
    return OwnerSigned(
      body: try signed.canonicalText(), keyId: gesture.keyId, signature: signatures[0])
  }

  /// The opening of the app, with the look that opens it (R-703).
  public static func sign(_ body: OwnerUnlock, with look: any KeptLook) throws -> OwnerSigned {
    let signed = SignedBody.owner(.unlock(body))
    let signatures = try look.sign([signed])
    guard signatures.count == 1 else { throw GateError.noApprovalKey }
    return OwnerSigned(
      body: try signed.canonicalText(), keyId: look.keyId, signature: signatures[0])
  }

  /// One prompt for all of them.
  public func sign(_ bodies: [OwnerBody], reason: String) async throws -> [OwnerSigned] {
    try await sign(bodies.map(SignedBody.owner), reason: reason).map {
      OwnerSigned(body: $0.body, keyId: $0.keyId, signature: $0.signature)
    }
  }

  /// The device fills in who signs and when. The rest stays as the daemon made it.
  private func filled(_ grant: GrantBody) -> GrantBody {
    var grant = grant
    grant.deviceId = deviceId
    grant.nonce = Wire.nonce()
    grant.issuedAt = now().millis
    return grant
  }

  private func sign(_ bodies: [SignedBody], reason: String) async throws -> [SignedAuthority] {
    guard let signer else { throw GateError.noApprovalKey }
    let all = bodies + (rider.map { [.owner($0.body)] } ?? [])
    let signatures = try await signatures(
      of: all, by: signer, reason: rider.map { "\(reason) \($0.words)" } ?? reason)
    guard signatures.count == all.count else { throw GateError.noApprovalKey }
    var signed = try zip(all, signatures).map { body, signature in
      let kind: SignedAuthority.Kind = if case .grant = body { .grant } else { .approval }
      return SignedAuthority(
        kind: kind, body: try body.canonicalText(), keyId: signer.keyId, signature: signature)
    }
    if let rider { rider.taken(OwnerSigned(signed.removeLast())) }
    return signed
  }

  /// With the look that is kept, and where that no longer counts with a new one.
  private func signatures(
    of bodies: [SignedBody], by signer: any ApprovalSigner, reason: String
  ) async throws -> [String] {
    if let look, look.keyId == signer.keyId, let kept = try? look.sign(bodies) { return kept }
    return try await signer.sign(bodies, reason: reason)
  }
}

extension OwnerSigned {
  fileprivate init(_ signed: SignedAuthority) {
    self.init(body: signed.body, keyId: signed.keyId, signature: signed.signature)
  }
}
