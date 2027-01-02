import Foundation
import Synchronization
import XinuProtocol
import XinuSigning

public struct AuthorityRequest: Sendable {
  public let content: ActionContent
  public let payload: Data
  public let authority: SignedAuthority
  public init(content: ActionContent, payload: Data, authority: SignedAuthority) {
    self.content = content
    self.payload = payload
    self.authority = authority
  }
}

public struct ExpectedOperation: Sendable {
  /// Whose switch must be on.
  public let namespace: String
  public let tool: String
  public let operation: String
  /// False until the lane that owns the operation sets it.
  public let acceptsGrant: Bool
  /// The same rule that the daemon registered with the policy engine.
  public let subject: @Sendable (ActionContent, Data) -> Subject?

  public init(
    namespace: String, tool: String, operation: String, acceptsGrant: Bool = false,
    subject: @escaping @Sendable (ActionContent, Data) -> Subject?
  ) {
    self.namespace = namespace
    self.tool = tool
    self.operation = operation
    self.acceptsGrant = acceptsGrant
    self.subject = subject
  }
}

/// Only a verifier makes one. It says what may be done, and once.
public struct VerifiedAuthority: Sendable, Equatable {
  enum Use: Sendable, Equatable {
    case approval(name: String, digest: String)
    case grant(id: String, most: Int?)
    /// Its use was recorded when it was given out.
    case follow
  }
  /// Taken by the first `commitUse`, so nothing has to be remembered for longer than the value lives.
  final class Once: Sendable, Equatable {
    let isTaken = Mutex(false)
    static func == (a: Once, b: Once) -> Bool { a === b }
  }
  let once = Once()
  let use: Use
  let keyId: String
  public let content: ActionContent
  public let payload: Data
  public let expiresAt: Int
}

/// The operations that are signed call `verify` first and `commitUse` before the effect starts.
public protocol AuthorityVerifying: Sendable {
  func verify(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws
    -> VerifiedAuthority
  func commitUse(_ v: VerifiedAuthority) throws
  func followUp(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws
    -> VerifiedAuthority
}

/// The helper's own check of a signed permission (R-016), with keys and an epoch that the daemon cannot change.
public final class AuthorityVerifier: AuthorityVerifying {
  /// Contracts, section 11: how old a grant may be that the helper checks.
  static let grantAge = 30 * 24 * 60 * 60 * 1000
  /// How far the clock of the device that signed may be ahead of ours.
  static let clockSkew = 5 * 60 * 1000
  /// A used approval is remembered this much longer than it holds, in case the clock of the Mac is set back.
  static let margin = 24 * 60 * 60 * 1000
  public static let textGrants = "grants.apple.messages"

  private let state: StateBox
  private let machine: String

  /// `machine` is `host`, or the device id of a node.
  public init(state: StateBox, machine: String = "host") {
    self.state = state
    self.machine = machine
  }

  public func verify(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws
    -> VerifiedAuthority
  {
    let state = state.now
    try switchedOn(op, state)
    guard r.content.tool == op.tool, r.content.operation == op.operation,
      r.content.machine == machine
    else { throw mismatch("the permission is for another operation or machine") }
    if r.authority.kind == .grant {
      guard op.acceptsGrant,
        op.namespace != "apple.messages" || state.switches.contains(Self.textGrants)
      else { throw HelperFailure(.policyBlocked, "this operation needs an approval of its own") }
    }
    switch r.authority.kind {
    case .approval:
      let (body, digest, name) = try approval(r, state, now)
      guard state.used[name] == nil else { throw Self.usedBefore }
      return VerifiedAuthority(
        use: .approval(name: name, digest: digest), keyId: r.authority.keyId, content: r.content,
        payload: r.payload, expiresAt: body.expiresAt)
    case .grant: return try grant(r, op, state, now)
    }
  }

  public func commitUse(_ v: VerifiedAuthority) throws {
    try v.once.isTaken.withLock { isTaken in
      guard !isTaken else { throw Self.usedBefore }
      try state.change { state in
        try Self.key(v.keyId, state)
        switch v.use {
        case .approval(let name, let digest):
          guard state.used[name] == nil else { throw Self.usedBefore }
          state.used[name] = .init(
            expiresAt: v.expiresAt, digest: digest, operation: v.content.operation)
        case .grant(let id, let most):
          guard !state.revokedGrants.contains(id) else { throw Self.revoked }
          let uses = state.grantUses[id, default: 0]
          guard most.map({ uses < $0 }) ?? true else { throw Self.usedBefore }
          state.grantUses[id] = uses + 1
        case .follow: throw Self.usedBefore
        }
      }
      isTaken = true
    }
  }

  /// One later call with an approval that was just used, for the same action: the code of a sign-in. It is recorded
  /// here, so a second one is refused, whatever became of the first.
  public func followUp(_ r: AuthorityRequest, for op: ExpectedOperation, now: Date) throws
    -> VerifiedAuthority
  {
    guard op.namespace == "cred", r.content.tool == op.tool, r.content.operation == op.operation,
      r.content.machine == machine
    else { throw mismatch("the permission is for another operation or machine") }
    guard r.authority.kind == .approval else {
      throw HelperFailure(.policyBlocked, "only an approval has a follow-up")
    }
    return try state.change { state in
      try switchedOn(op, state)
      let (body, digest, name) = try approval(r, state, now)
      guard var used = state.used[name], !used.followed, used.digest == digest,
        used.operation == op.operation
      else { throw Self.usedBefore }
      used.followed = true
      state.used[name] = used
      return VerifiedAuthority(
        use: .follow, keyId: r.authority.keyId, content: r.content, payload: r.payload,
        expiresAt: body.expiresAt)
    }
  }

  /// Forgets what can no longer be used. The health check calls it.
  public func prune(now: Date) throws {
    let limit = now.millis - Self.margin
    try state.change { $0.used = $0.used.filter { $0.value.expiresAt > limit } }
  }

  private static let usedBefore = HelperFailure(.conflict, "this permission was used before")
  private static let revoked = HelperFailure(.policyBlocked, "this grant was revoked")
  private func mismatch(_ why: String) -> HelperFailure { HelperFailure(.approvalMismatch, why) }

  private func switchedOn(_ op: ExpectedOperation, _ state: HelperState) throws {
    // What the owner keeps here is let out by their own signature on that very act, and by no switch of the Mac.
    guard ["cred", "vault"].contains(op.namespace) || state.switches.contains(op.namespace) else {
      throw switchedOff(op.namespace)
    }
  }

  /// The key, when it signs for the owner: it is active, and its device is here and theirs (R-541).
  @discardableResult
  static func key(_ id: String, _ state: HelperState) throws -> HelperState.ApprovalKey {
    let key = try known(id, state)
    guard state.devices[key.deviceId]?.asked != true else {
      throw HelperFailure(
        .policyBlocked, "the owner has not said yet that this device is theirs",
        details: ["reason": .string("not_yours_yet")])
    }
    return key
  }

  /// The key, when it is active and its device is still here.
  static func known(_ id: String, _ state: HelperState) throws -> HelperState.ApprovalKey {
    guard let key = state.keys[id], key.state != .pending else {
      throw HelperFailure(.badSignature, "the key is not one that was enrolled here")
    }
    guard key.state == .active, let device = state.devices[key.deviceId], !device.revoked,
      ["phone", "mac"].contains(device.kind)
    else { throw HelperFailure(.deviceRevoked, "the key or its device was revoked") }
    return key
  }

  /// The body, once the key and the signature over these very bytes were checked.
  private func signed(_ a: SignedAuthority, _ kind: SignedKind, _ state: HelperState) throws
    -> (SignedBody, HelperState.ApprovalKey)
  {
    let key = try Self.key(a.keyId, state)
    guard verifySignature(a.body, a.signature, key.pub) else {
      throw HelperFailure(.badSignature, "the signature does not check")
    }
    do {
      return (try parseSignedBody(a.body, expected: [kind]), key)
    } catch SigningError.otherKind {
      throw mismatch("the signature is of another kind")
    } catch {
      throw HelperFailure(.badSignature, "the signed text is not of the known form")
    }
  }

  private func contentDigest(_ r: AuthorityRequest) throws -> String {
    guard sha256Hex(r.payload) == r.content.payloadSha256 else {
      throw mismatch("the payload is not the one that was approved")
    }
    guard let digest = try? actionDigest(r.content) else {
      throw mismatch("the content has no digest")
    }
    return digest
  }

  private func approval(_ r: AuthorityRequest, _ state: HelperState, _ now: Date) throws -> (
    ApprovalBody, digest: String, name: String
  ) {
    let (parsed, key) = try signed(r.authority, .approval, state)
    guard case .approval(let body) = parsed, body.deviceId == key.deviceId else {
      throw mismatch("the approval is of another device")
    }
    guard body.epoch == state.epoch else { throw Self.stale }
    let digest = try contentDigest(r)
    guard body.digest == digest, body.decision != .never else {
      throw mismatch("the approval is not for this action")
    }
    guard body.expiresAt > now.millis else {
      throw HelperFailure(.approvalExpired, "the approval has expired")
    }
    return (body, digest, "\(r.authority.keyId) \(body.nonce)")
  }

  static let stale = HelperFailure(.staleEpoch, "the permission is of another epoch")

  private func grant(
    _ r: AuthorityRequest, _ op: ExpectedOperation, _ state: HelperState, _ now: Date
  ) throws -> VerifiedAuthority {
    let (parsed, key) = try signed(r.authority, .grant, state)
    guard case .grant(let body) = parsed, body.deviceId == key.deviceId else {
      throw mismatch("the grant is of another device")
    }
    guard body.epoch == state.epoch else { throw Self.stale }
    guard !state.revokedGrants.contains(body.grantId) else { throw Self.revoked }
    _ = try contentDigest(r)
    let at = now.millis
    guard body.issuedAt <= at + Self.clockSkew else {
      throw mismatch("the grant begins in the future")
    }
    guard at - body.issuedAt <= Self.grantAge, body.notAfter > at else {
      throw HelperFailure(.approvalExpired, "the grant is over")
    }
    guard body.tool == r.content.tool, body.operation == r.content.operation,
      body.binding == r.content.binding, let subject = op.subject(r.content, r.payload),
      subject == body.subject
    else { throw mismatch("the grant does not cover this action") }
    if let most = body.maxUses, state.grantUses[body.grantId, default: 0] >= most {
      throw Self.usedBefore
    }
    return VerifiedAuthority(
      use: .grant(id: body.grantId, most: body.maxUses), keyId: r.authority.keyId,
      content: r.content, payload: r.payload, expiresAt: body.notAfter)
  }
}

func switchedOff(_ namespace: String) -> HelperFailure {
  HelperFailure(
    .permissionMissing, "\(namespace) is switched off",
    details: ["reason": .string("switched_off")])
}

extension Date {
  public var millis: Int { Int((timeIntervalSince1970 * 1000).rounded()) }
}
