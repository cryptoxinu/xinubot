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
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.rider = rider
    self.signer = signer
    self.deviceId = deviceId
    self.epoch = epoch
    self.now = now
  }

  public var canSign: Bool { signer != nil }

  /// Signs one decision and, for `task` and `always`, the grant that was shown with it, under one Face ID.
  public func decide(
    _ approval: VerifiedApproval, _ decision: ApprovalDecision, covering: Set<GrantSwitch>,
    despite: Bool, reason: String
  ) async throws -> (authority: SignedAuthority, grant: SignedAuthority?) {
    guard let kind = ApprovalBody.Decision(rawValue: decision.rawValue),
      approval.choices.contains(decision), covering.isSubset(of: approval.covers)
    else { throw GateError.notOffered }
    guard approval.epoch == epoch else { throw GateError.otherEpoch }
    guard approval.expiresAt > now() else { throw GateError.expired }
    let body = ApprovalBody(
      actionId: approval.actionId, digest: approval.digest, decision: kind,
      expiresAt: approval.expiresAt.millis, epoch: epoch, policyVersion: approval.policyVersion,
      deviceId: deviceId, nonce: Wire.nonce(),
      despite: despite && !approval.earlier.isEmpty ? approval.earlier.map(\.id) : nil)
    var bodies: [SignedBody] = [.approval(body)]
    if decision == .task || decision == .always {
      guard let grant = approval.grant(for: decision, covering: covering) else {
        throw GateError.notOffered
      }
      bodies.append(.grant(filled(grant)))
    }
    let signed = try await sign(bodies, reason: reason)
    return (signed[0], signed.count > 1 ? signed[1] : nil)
  }

  /// Renews every grant of a renewal card under one Face ID.
  public func renew(_ grants: [GrantBody], reason: String) async throws -> [SignedAuthority] {
    guard !grants.isEmpty else { throw GateError.notOffered }
    guard grants.allSatisfy({ $0.epoch == epoch }) else { throw GateError.otherEpoch }
    return try await sign(grants.map { .grant(filled($0)) }, reason: reason)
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
    let signatures = try await signer.sign(
      all, reason: rider.map { "\(reason) \($0.words)" } ?? reason)
    guard signatures.count == all.count else { throw GateError.noApprovalKey }
    var signed = try zip(all, signatures).map { body, signature in
      let kind: SignedAuthority.Kind = if case .grant = body { .grant } else { .approval }
      return SignedAuthority(
        kind: kind, body: try body.canonicalText(), keyId: signer.keyId, signature: signature)
    }
    if let rider { rider.taken(OwnerSigned(signed.removeLast())) }
    return signed
  }
}

extension OwnerSigned {
  fileprivate init(_ signed: SignedAuthority) {
    self.init(body: signed.body, keyId: signed.keyId, signature: signed.signature)
  }
}
