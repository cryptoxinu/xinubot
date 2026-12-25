import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

public enum PairingReason: Sendable, Equatable {
  case first
  /// The enrolled face changed. The daemon adds an approval key only together with a new device, so both keys are new
  /// and the old device is revoked afterwards. Outbox, ledger and audit head stay.
  case newKeys
  /// The Mac came back from a backup, with a new key. It proves that with the secret that this device once gave it, and
  /// the owner compares the digits. The device key stays, by which the daemon knows what it took before; the approval
  /// key is new. Outbox, ledger and audit head stay, and nothing goes out by itself. A Mac that has no proof gets none
  /// of it, and is told nothing of a pairing before (R-544).
  case afterRestore
}

public enum PairingFailure: Error, Equatable {
  case notACode
  /// The host that answered is not the one whose code was scanned.
  case wrongKey
  /// The code names another Mac than the one this device belongs to. Unpair first.
  case alreadyPaired
  case unreachable
  /// Declined on one of the two screens, or the time ran out.
  case declined
  case noFaceID
  case tooOld(LinkState.TooOld)
  case refused
}

/// Pairs this device with the daemon whose code was scanned. Until both screens have said yes no key counts, and any
/// other end removes what was made here.
@MainActor @Observable
public final class Pairing {
  public enum Step: Equatable {
    case scan, claiming
    /// After a restore: the Mac could not prove that it is the same. It was told nothing, and the owner decides whether
    /// this device begins anew there.
    case unproven
    case match(digits: String)
    /// This side said yes; the Mac has not yet.
    case waiting
    case done
    case failed(PairingFailure)
  }

  public private(set) var step: Step = .scan
  public let reason: PairingReason

  @ObservationIgnored private let vault: any KeyVault
  /// The pairing that gets new keys. Nil for the first one.
  @ObservationIgnored private let current: Identity?
  @ObservationIgnored private let transport: @Sendable (String) -> (any Transport)?
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  /// Writes down which keys are made next, or refuses.
  @ObservationIgnored private let onKeys: @MainActor (Pairing, KeyRef) throws -> Void
  /// Removes the keys of a pairing that came to nothing.
  @ObservationIgnored private let onFailed: @MainActor (KeyRef) -> Void
  /// Makes the new identity the one that counts, or refuses.
  @ObservationIgnored private let onDone: @MainActor (Pairing, Identity) async throws -> Void
  @ObservationIgnored private var claim: Claim?
  @ObservationIgnored private var offer: Offer?
  @ObservationIgnored private var keys: KeyRef?
  /// The owner left. Whatever is still on its way ends without effect.
  @ObservationIgnored private var isOver = false

  /// A code that was read, and who shall be named there.
  private struct Offer {
    let code: PairingCode
    let transport: any Transport
    let name: String
    let kind: DeviceKind
    var isAnotherMac = false
  }

  private struct Claim {
    let daemon: Daemon
    let host: String
    let deviceId: DeviceId
    let keyHash: String
  }

  init(
    _ reason: PairingReason, current: Identity?, vault: any KeyVault,
    transport: @escaping @Sendable (String) -> (any Transport)?, clock: any Clock<Duration>,
    now: @escaping @Sendable () -> Date,
    onKeys: @escaping @MainActor (Pairing, KeyRef) throws -> Void,
    onFailed: @escaping @MainActor (KeyRef) -> Void,
    onDone: @escaping @MainActor (Pairing, Identity) async throws -> Void
  ) {
    self.reason = reason
    self.current = current
    self.vault = vault
    self.transport = transport
    self.clock = clock
    self.now = now
    self.onKeys = onKeys
    self.onFailed = onFailed
    self.onDone = onDone
  }

  public func again() { if case .failed = step { step = .scan } }

  /// Takes the text the camera read. No link, picture or clipboard leads here.
  public func scanned(_ text: String, deviceName: String, kind: DeviceKind = .phone) async {
    guard step == .scan else { return }
    guard let code = PairingCode(scanned: text), let transport = transport(code.host) else {
      step = .failed(.notACode)
      return
    }
    // Nobody else gets a word, a greeting included.
    guard
      reason == .first
        || current.map({ code.names($0.daemonPub) == (reason == .newKeys) }) == true
    else {
      step = .failed(.alreadyPaired)
      return
    }
    await claim(Offer(code: code, transport: transport, name: deviceName, kind: kind))
  }

  /// The Mac proved nothing, and the owner wants this device there all the same: as a new one, that brings nothing.
  public func goOnAsNewDevice() async {
    guard step == .unproven, var offer else { return }
    offer.isAnotherMac = true
    await claim(offer)
  }

  private func claim(_ offer: Offer) async {
    step = .claiming
    self.offer = offer
    do { try await claimed(offer) } catch { fail(error) }
  }

  private func claimed(_ offer: Offer) async throws {
    let (code, transport) = (offer.code, offer.transport)
    // The code is spent only at the host that owns the key in it.
    let hello = try await Daemon.hello(transport)
    let daemonPub = hello.daemonPub
    guard code.names(daemonPub) else { throw PairingFailure.wrongKey }
    if let side = hello.tooOld { throw DaemonError.tooOld(side) }
    let former = reason == .afterRestore ? current : nil
    if let former, !offer.isAnotherMac {
      guard try await proves(transport, daemonPub, that: former) else {
        try checkOwnerIsHere()
        step = .unproven
        return
      }
    }
    try checkOwnerIsHere()
    let restored = offer.isAnotherMac ? nil : former
    let keys =
      reason == .newKeys
      ? current.map { KeyRef(for: $0.pairing) } ?? KeyRef(with: daemonPub)
      : KeyRef(with: daemonPub)
    try onKeys(self, keys)
    self.keys = keys
    let signer =
      try restored.map { try vault.keepDeviceKey(of: $0.keys, as: keys) }
      ?? vault.makeDeviceKey(keys)
    let approval = try vault.makeApprovalKey(keys)
    guard let kind = PairingBody.DeviceKind(rawValue: offer.kind.rawValue) else {
      throw PairingFailure.refused
    }
    let body = PairingBody(
      code: code.code, daemonKeyHash: code.daemonKeyHash, name: offer.name, deviceKind: kind,
      signPub: signer.publicKey, approvePub: approval.publicKey,
      approveKeyKind: PairingBody.ApproveKeyKind(rawValue: vault.approvalKeyKind),
      rePair: restored.map { RePair(deviceId: $0.deviceId, epoch: $0.epoch) })
    let daemon = Daemon(
      transport: transport, signer: signer, deviceId: signer.keyId, daemonPub: daemonPub, now: now)
    let answer: PairCompleteAnswer = try await daemon.call(
      "POST", "/pair/complete", try signed(body, by: signer))
    try checkOwnerIsHere()
    // The digits are worked out here; the ones in the answer must be the same.
    guard let deviceId = answer.deviceId, answer.daemonPub == daemonPub,
      let digits = Wire.sixDigits(daemonPub: daemonPub, signPub: signer.publicKey),
      answer.sixDigits == digits
    else { throw PairingFailure.wrongKey }
    claim = Claim(
      daemon: daemon, host: code.host, deviceId: deviceId, keyHash: code.daemonKeyHash)
    step = .match(digits: digits)
  }

  /// Whether the daemon there has the secret that this device gave to the one it knew. It is asked with a number that
  /// means nothing, and without a word about who asks.
  private func proves(
    _ transport: any Transport, _ daemonPub: String, that former: Identity
  ) async throws -> Bool {
    let nonce = Wire.nonce()
    guard let secret = former.continuity?.secret, let hash = Wire.keyHash(daemonPub),
      let proof = try successorProof(secret: secret, nonce: nonce, daemonKeyHash: hash)
    else { return false }
    return try await Daemon.successorProofs(transport, nonce: nonce).contains(proof)
  }

  private func signed(_ body: some Encodable, by signer: any DeviceSigner) throws -> SignedPairing {
    let text = try canonicalJson(body)
    return SignedPairing(body: text, signature: try signer.sign(Data(text.utf8)))
  }

  /// "They match" or "No".
  public func answer(match: Bool) async {
    guard case .match = step, let claim else { return }
    step = match ? .waiting : .claiming
    do {
      let reply = PairingAnswer(
        deviceId: claim.deviceId, daemonKeyHash: claim.keyHash, match: match)
      try await tell(claim, signed(reply, by: claim.daemon.signer))
      guard match else { throw PairingFailure.declined }
      try await finish(claim, waitForTheMac(claim))
    } catch { fail(error) }
  }

  /// The Mac takes one answer. When the word that it did gets lost, the next try is refused, and that is as good.
  private func tell(_ claim: Claim, _ answer: SignedPairing) async throws {
    for isLast in [false, false, false, true] {
      do {
        let _: PairCompleteAnswer = try await claim.daemon.call("POST", "/pair/complete", answer)
        return
      } catch  where !isLast && (error is TransportError || error as? DaemonError == .down) {
      } catch DaemonError.refused(let body) where body.code == .conflict { return }
      try await clock.sleep(for: .seconds(1))
    }
  }

  private func waitForTheMac(_ claim: Claim) async throws -> PairStatus {
    let end = now().addingTimeInterval(300)
    while now() < end {
      try checkOwnerIsHere()
      do {
        let status: PairStatus = try await claim.daemon.get("/pair/status")
        guard status.daemonPub == claim.daemon.daemonPub else { throw PairingFailure.wrongKey }
        return status
      } catch DaemonError.refused(let body) where body.code == .pairingPending {
      } catch DaemonError.unsigned(let body) where body.code == .pairingPending {
      } catch  where error is TransportError || error as? DaemonError == .down {}
      try await clock.sleep(for: .seconds(1))
    }
    throw PairingFailure.declined
  }

  private func finish(_ claim: Claim, _ status: PairStatus) async throws {
    try checkOwnerIsHere()
    guard let keys else { throw PairingFailure.declined }
    var identity = Identity(
      host: claim.host, daemonPub: status.daemonPub, deviceId: status.deviceId,
      epoch: status.epoch, keys: keys)
    if let current, reason == .afterRestore {
      identity.formerPairing = current.pairing
      if offer?.isAnotherMac == true { identity.isAnotherMac = true }
    }
    // What this device knows of the log and of the other devices holds for the Mac that it knew.
    if let current, identity.isAnotherMac != true {
      identity.previews = current.previews
      identity.auditN = current.auditN
      identity.auditHash = current.auditHash
      identity.auditEpoch = current.auditEpoch
      identity.auditNote = current.auditNote
      identity.knownDevices = current.knownDevices
    }
    try await onDone(self, identity)
    step = .done
  }

  private func checkOwnerIsHere() throws {
    if isOver { throw PairingFailure.declined }
  }

  private func fail(_ error: any Error) {
    if let keys { onFailed(keys) }
    (claim, keys, offer) = (nil, nil, nil)
    step = .failed(Self.failure(error))
  }

  private static func failure(_ error: any Error) -> PairingFailure {
    switch error {
    case let failure as PairingFailure: failure
    case KeyVaultError.noBiometry: .noFaceID
    case DaemonError.notVerified: .wrongKey
    case DaemonError.tooOld(let side): .tooOld(side)
    case DaemonError.refused(let body), DaemonError.unsigned(let body):
      body.code == .notFound ? .declined : .refused
    case is TransportError, DaemonError.down: .unreachable
    default: .refused
    }
  }

  /// The owner left the screen before the end.
  public func cancel() async {
    if case .match = step { await answer(match: false) }
    abandon()
  }

  /// Ends it here without a word to anybody.
  func abandon() { isOver = true }
}
