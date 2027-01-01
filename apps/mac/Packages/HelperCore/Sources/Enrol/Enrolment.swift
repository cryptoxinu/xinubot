import Foundation
import XinuProtocol
import XinuSigning

/// Devices and keys as the daemon reports them. Only a body that the owner signed on another device adds a key here
/// (rules 15 and 28). A node uses the same code.
public struct Enrolment: Sendable {
  private let state: StateBox
  public init(state: StateBox) { self.state = state }

  public func enrol(_ p: DeviceEnrolParams) throws {
    let digest = Self.digest(p)
    try state.change { state in
      if try Self.isRepeat(p, digest, state) { return }
      try Self.check(p, state)
      let bare = p.offer.approvePub == nil
      state.devices[p.deviceId] = .init(
        name: p.offer.name, kind: p.offer.kind.rawValue, signPub: p.offer.signPub,
        enrolment: bare ? digest : nil, asked: true)
      guard let pub = p.offer.approvePub else { return }
      let replaces = state.activeKey(of: p.deviceId) != nil
      state.keys[p.keyId] = .init(
        deviceId: p.deviceId, pub: pub, state: replaces ? .pending : .active, way: .device,
        enrolment: digest)
    }
  }

  /// Throws what `enrol` would throw, and keeps nothing.
  func check(_ p: DeviceEnrolParams) throws {
    let state = state.now
    if try !Self.isRepeat(p, Self.digest(p), state) { try Self.check(p, state) }
  }

  private static func digest(_ p: DeviceEnrolParams) -> String {
    sha256Hex(p.owner.body + "\n" + p.owner.signature)
  }

  private static func check(_ p: DeviceEnrolParams, _ state: HelperState) throws {
    // One that the owner is still asked about may let in another: that one is asked about as well.
    let signer = try AuthorityVerifier.known(p.owner.keyId, state)
    guard signer.deviceId != p.deviceId else {
      throw HelperFailure(.badSignature, "a device does not enrol itself")
    }
    let body = try signedBody(p.owner, by: signer)
    guard body.epoch == state.epoch else { throw AuthorityVerifier.stale }
    guard body.deviceId == signer.deviceId, same(body, p.offer) else {
      throw mismatch("the signed text is not of this offer")
    }
    guard p.offer.kind == .mac || !p.offer.hostInstalled else {
      throw mismatch("no phone runs Xinu Host")
    }
    // Whatever stands on it signs nothing for the owner (R-683).
    guard p.offer.kind != .node || p.offer.approvePub == nil else {
      throw mismatch("a Mac that only helps approves nothing")
    }
    guard let proof = try? offerProofText(p.offer),
      verifySignature(proof, p.offer.proof, p.offer.signPub)
    else { throw HelperFailure(.badSignature, "the offer does not prove its key") }
    guard keyId(of: p.offer.approvePub ?? p.offer.signPub) == p.keyId else {
      throw mismatch("the key id is not of the key in the offer")
    }
    let isRevoked = state.devices[p.deviceId]?.revoked ?? false
    guard !isRevoked, state.keys[p.keyId] == nil,
      !state.devices.values.contains(where: { $0.revoked && $0.signPub == p.offer.signPub })
    else { throw revoked }
    if let known = state.devices[p.deviceId],
      known.signPub != p.offer.signPub || known.kind != p.offer.kind.rawValue
    {
      throw mismatch("the device id belongs to another key or kind")
    }
  }

  /// The owner has said that this device is theirs, or nobody had to be asked: from now on its signatures count here. One
  /// that is not known, or was revoked, changes nothing.
  public func deviceVouched(_ deviceId: String) throws {
    try state.change { state in state.devices[deviceId]?.asked = nil }
  }

  /// The device is forgotten and each key named is retired. `isPending` when the daemon still has to learn of it; what
  /// comes from the daemon ends that.
  public func deviceRevoked(_ deviceId: String, keyIds: [String], isPending: Bool = false) throws {
    try state.change { state in
      var pending = state.pendingRevocations ?? []
      if isPending { pending.insert(deviceId) } else { pending.remove(deviceId) }
      state.pendingRevocations = pending.isEmpty ? nil : pending
      state.devices[deviceId, default: .init(name: "", kind: "", signPub: "")].revoked = true
      let ofDevice = state.keys.filter { $0.value.deviceId == deviceId }.keys
      for id in Set(keyIds).union(ofDevice) { Self.retire(id, &state) }
    }
  }

  /// The daemon has said that it knows of the revocation.
  public func revocationArrived(_ deviceId: String) throws {
    try state.change { state in
      state.pendingRevocations?.remove(deviceId)
      if state.pendingRevocations?.isEmpty == true { state.pendingRevocations = nil }
    }
  }
  public var pendingRevocations: Set<String> { state.now.pendingRevocations ?? [] }
  public func isRevoked(_ deviceId: String) -> Bool { state.now.devices[deviceId]?.revoked == true }
  public func name(of deviceId: String) -> String { state.now.devices[deviceId]?.name ?? "" }

  /// Takes trust away. Only `activates` gives any, to a key that the owner signed for the same device, in one write.
  public func keyRetired(_ keyId: String, activates: String?) throws {
    try state.change { state in
      let old = state.keys[keyId]
      Self.retire(keyId, &state)
      guard let activates, let new = state.keys[activates], new.state != .active else {
        if activates.map({ state.keys[$0] == nil }) ?? false {
          throw Self.mismatch("the replacement is not known here")
        }
        return
      }
      // Said again after the replacement was itself replaced.
      if new.state == .retired { return }
      guard new.way == .device, new.deviceId == old?.deviceId,
        state.activeKey(of: new.deviceId) == nil
      else { throw Self.mismatch("the replacement is not a key of this device") }
      state.keys[activates]?.state = .active
    }
  }

  public func grantRevoked(_ grantId: String) throws {
    try state.change { state in
      _ = state.revokedGrants.insert(grantId)
      state.grantUses[grantId] = nil
    }
  }

  private static func retire(_ id: String, _ state: inout HelperState) {
    state.keys[id, default: .init(deviceId: "", pub: "", state: .retired, way: .device)].state =
      .retired
  }

  private static let revoked = HelperFailure(
    .deviceRevoked, "the device was revoked, or the key was used before")
  private static func mismatch(_ why: String) -> HelperFailure {
    HelperFailure(.approvalMismatch, why)
  }

  private static func isRepeat(_ p: DeviceEnrolParams, _ digest: String, _ state: HelperState)
    throws -> Bool
  {
    guard let device = state.devices[p.deviceId] else { return false }
    if device.revoked { throw revoked }
    if p.offer.approvePub == nil { return device.enrolment == digest }
    guard let key = state.keys[p.keyId], key.enrolment == digest, key.deviceId == p.deviceId
    else { return false }
    if key.state == .retired { throw revoked }
    return true
  }

  private static func signedBody(_ owner: OwnerSigned, by key: HelperState.ApprovalKey) throws
    -> OwnerDevice
  {
    guard verifySignature(owner.body, owner.signature, key.pub) else {
      throw HelperFailure(.badSignature, "the signature does not check")
    }
    do {
      guard case .owner(.device(let body)) = try parseSignedBody(owner.body, expected: [.device])
      else { throw SigningError.otherKind }
      return body
    } catch SigningError.otherKind {
      throw mismatch("the signature is of another kind")
    } catch {
      throw HelperFailure(.badSignature, "the signed text is not of the known form")
    }
  }

  private static func same(_ body: OwnerDevice, _ offer: PairingOffer) -> Bool {
    body.offerId == offer.offerId && body.offerIssuedAt == offer.issuedAt
      && body.offerExpiresAt == offer.expiresAt && body.name == offer.name
      && body.deviceKind.rawValue == offer.kind.rawValue && body.signPub == offer.signPub
      && body.approvePub == offer.approvePub && body.hostInstalled == offer.hostInstalled
      && body.link == offer.link
  }
}
