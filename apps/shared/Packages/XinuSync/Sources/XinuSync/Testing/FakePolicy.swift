#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// Thrown by a stand-in, it goes to the app as a signed refusal.
  public struct Refusal: Error {
    public let body: ErrorBody

    init(body: ErrorBody) { self.body = body }
    public init(_ code: ErrorCode, _ why: String? = nil, _ details: JSONObject? = nil) {
      body = ErrorBody(
        code: code, message: why ?? code.rawValue, retryable: false, details: details)
    }
  }

  /// Takes signatures as the policy engine of the daemon does (`daemon/src/policy`: `decision.ts`, `minting.ts` and
  /// `owner-authority.ts`), and refuses all that those refuse. What passes here and not there is a mistake here.
  struct FakePolicy {
    /// What one action offered, on its card or in the answer of `/drafts/{id}/prepare`.
    struct Offer {
      var runId: RunId?
      let digest: Sha256
      let epoch: Int
      let policyVersion: Int
      let expiresAt: Millis
      let choices: [ApprovalDecision]
      let grant: GrantBody?
      var selection: MandateOffer?
      let covers: [GrantSwitch]
      let earlier: [String]
      /// Of a draft that goes out as several posts: one yes names them all, in their order.
      var series: PreparedSeries?

      init(_ card: ApprovalCard, run: RunId?) {
        (runId, digest, epoch) = (run, sha256Hex(card.digestInput), card.epoch)
        (policyVersion, expiresAt, choices) = (card.policyVersion, card.expiresAt, card.choices)
        (grant, covers, earlier) = (card.grant, card.covers, card.earlier.map(\.id))
        selection = card.selection
      }

      init(_ answer: PrepareAnswer) {
        (runId, digest, epoch) = (nil, answer.digest, answer.epoch)
        (policyVersion, expiresAt) = (answer.policyVersion, answer.expiresAt)
        (choices, grant, covers) = (answer.choices, answer.grant, answer.covers)
        earlier = answer.earlier.map(\.id)
        series = answer.series
      }
    }

    /// Approval keys by their id, each with the device that may use it.
    private var keys: [String: (pub: String, device: DeviceId)] = [:]
    private var nonces: Set<String> = []

    /// A device has one, and a new one takes its place.
    mutating func take(key pub: String, of device: DeviceId) {
      _ = drop(device)
      if let id = Wire.keyId(pub) { keys[id] = (pub, device) }
    }

    func keyId(of device: DeviceId) -> String? { keys.first { $0.value.device == device }?.key }

    /// The ids of the keys that ended.
    mutating func drop(_ device: DeviceId) -> [String] {
      let ended = keys.filter { $0.value.device == device }.map(\.key).sorted()
      for id in ended { keys[id] = nil }
      return ended
    }

    mutating func decide(
      _ action: ActionId, _ offer: Offer, _ request: DecisionRequest, by device: DeviceId,
      epoch: Int, at now: Millis, isActive: (RunId) -> Bool
    ) throws -> MandateBody? {
      guard request.decision != .deny else { return nil }
      if request.decision == .task, offer.runId.map(isActive) != true {
        throw Refusal(.conflict, "the task has ended")
      }
      if let series = offer.series {
        return try decide(series, offer, request, by: device, epoch: epoch, at: now)
      }
      guard let authority = request.authority, authority.kind == .approval,
        case .approval(let body)? = try? parseSignedBody(authority.body, expected: [.approval])
      else { throw Refusal(.approvalMismatch, "no signed approval") }
      try check(authority.body, authority.signature, by: authority.keyId, of: device)
      guard body.deviceId == device else { throw Refusal(.badSignature) }
      guard body.actionId == action, body.digest == offer.digest, body.epoch == offer.epoch,
        body.policyVersion == offer.policyVersion, body.expiresAt <= offer.expiresAt
      else { throw Refusal(.approvalMismatch, "for another action") }
      guard offer.epoch == epoch else { throw Refusal(.staleEpoch) }
      guard body.expiresAt > now else { throw Refusal(.approvalExpired) }
      guard body.decision.rawValue == request.decision.rawValue,
        offer.choices.contains(request.decision),
        Set(body.despite ?? []) == Set(offer.earlier)
      else { throw Refusal(.approvalMismatch, "not what was offered") }
      try use(body.nonce)

      if request.decision == .always {
        guard request.grant == nil, let sheet = request.selection, let offered = offer.selection,
          sheet.sheet.keyId == authority.keyId
        else { throw Refusal(.approvalMismatch, "the sheet is missing") }
        return try take(sheet, as: offered, by: device, epoch: epoch, at: now)
      }
      guard request.decision == .task else {
        guard request.grant == nil, request.selection == nil else {
          throw Refusal(.approvalMismatch, "makes no grant")
        }
        return nil
      }
      guard let signed = request.grant, var minted = offer.grant, signed.keyId == authority.keyId
      else { throw Refusal(.approvalMismatch, "the grant is missing") }
      (minted.scope, minted.runId) = (.task, offer.runId)
      try take(signed, as: minted, covers: offer.covers, by: device, at: now)
      return nil
    }

    /// As `#series` in `daemon/src/policy/decision.ts`: allowed once and as it is, or not at all.
    private mutating func decide(
      _ series: PreparedSeries, _ offer: Offer, _ request: DecisionRequest, by device: DeviceId,
      epoch: Int, at now: Millis
    ) throws -> MandateBody? {
      guard request.decision == .once, request.grant == nil, request.selection == nil,
        let authority = request.authority, authority.kind == .approval,
        case .series(let body)? = try? parseSignedBody(
          authority.body, expected: [.approvalSeries])
      else { throw Refusal(.approvalMismatch, "no approval of a series") }
      try check(authority.body, authority.signature, by: authority.keyId, of: device)
      guard body.deviceId == device else { throw Refusal(.badSignature) }
      let members = series.members.map { SeriesMember(actionId: $0.actionId, digest: $0.digest) }
      guard body.seriesId == series.seriesId, body.members == members, body.epoch == offer.epoch,
        body.policyVersion == offer.policyVersion, body.expiresAt <= offer.expiresAt,
        Set(body.despite ?? []) == Set(offer.earlier)
      else { throw Refusal(.approvalMismatch, "for another series") }
      guard offer.epoch == epoch else { throw Refusal(.staleEpoch) }
      guard body.expiresAt > now else { throw Refusal(.approvalExpired) }
      try use(body.nonce)
      return nil
    }

    /// The signed grant is the minted one, or narrower.
    mutating func take(
      _ signed: SignedAuthority, as minted: GrantBody, covers: [GrantSwitch], by device: DeviceId,
      at now: Millis
    ) throws {
      let differs = Refusal(.approvalMismatch, "the signed grant differs from the one shown")
      guard signed.kind == .grant,
        case .grant(let body)? = try? parseSignedBody(signed.body, expected: [.grant])
      else { throw differs }
      try check(signed.body, signed.signature, by: signed.keyId, of: device)
      var asMinted = body
      (asMinted.deviceId, asMinted.nonce) = (minted.deviceId, minted.nonce)
      (asMinted.issuedAt, asMinted.notAfter) = (minted.issuedAt, minted.notAfter)
      (asMinted.coversTainted, asMinted.coversDisclosure) = (false, false)
      asMinted.maxUses = minted.maxUses
      var plain = minted
      (plain.coversTainted, plain.coversDisclosure) = (false, false)
      guard body.deviceId == device, asMinted == plain,
        !body.coversTainted || covers.contains(.tainted),
        !body.coversDisclosure || covers.contains(.disclosure),
        body.notAfter <= minted.notAfter, body.notAfter > now,
        minted.maxUses.map({ 1...$0 ~= body.maxUses ?? 0 }) ?? (body.maxUses ?? 1 >= 1),
        abs(body.issuedAt - now) <= 60_000
      else { throw differs }
      try use(body.nonce)
    }

    /// A body that the owner signed counts for one kind of request.
    mutating func owner(
      _ signed: OwnerSigned?, _ kinds: [SignedKind], by device: DeviceId, epoch: Int, at now: Millis
    ) throws -> OwnerBody {
      guard let signed else { throw Refusal(.needsApproval) }
      guard case .owner(let body)? = try? parseSignedBody(signed.body, expected: kinds),
        let fields = try? JSONDecoder().decode(OwnerFields.self, from: Data(signed.body.utf8))
      else { throw Refusal(.approvalMismatch, "for another kind of act") }
      try check(signed.body, signed.signature, by: signed.keyId, of: device)
      guard fields.deviceId == device else { throw Refusal(.badSignature) }
      guard fields.epoch == epoch else { throw Refusal(.staleEpoch) }
      guard fields.expiresAt > now else { throw Refusal(.approvalExpired) }
      try use(fields.nonce)
      return body
    }

    private struct OwnerFields: Decodable {
      let deviceId: DeviceId
      let epoch: Int
      let expiresAt: Millis
      let nonce: String
    }

    private func check(
      _ body: String, _ signature: String, by keyId: String, of device: DeviceId
    ) throws {
      guard let key = keys[keyId], key.device == device, verifySignature(body, signature, key.pub)
      else { throw Refusal(.badSignature) }
    }

    private mutating func use(_ nonce: String) throws {
      guard nonce.count >= 16 else { throw Refusal(.approvalMismatch, "no nonce") }
      guard nonces.insert(nonce).inserted else { throw Refusal(.conflict, "used before") }
    }
  }
#endif
