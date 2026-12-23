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
  /// The daemon came back from a backup with a new key. The device key stays, so that it knows what it took (R-135).
  case afterRestore
}

public enum PairingFailure: Error, Equatable {
  case notACode
  /// The host that answered is not the one whose code was scanned.
  case wrongKey
  case unreachable
  /// Declined on one of the two screens, or the time ran out.
  case declined
  case noFaceID
  case refused
}

/// Pairs this device with the daemon whose code was scanned. Until both screens have said yes no key counts, and any
/// other end removes what was made here.
@MainActor @Observable
public final class Pairing {
  public enum Step: Equatable {
    case scan, claiming
    case match(digits: String)
    /// This side said yes; the Mac has not yet.
    case waiting
    case done
    case failed(PairingFailure)
  }

  public private(set) var step: Step = .scan
  public let reason: PairingReason

  @ObservationIgnored private let vault: any KeyVault
  @ObservationIgnored private let identities: any IdentityStore
  @ObservationIgnored private let transport: @Sendable (String) -> (any Transport)?
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  /// The new identity, and the device that this one was before.
  @ObservationIgnored private let onDone: @MainActor (Identity, DeviceId?) async throws -> Void
  @ObservationIgnored private var claim: Claim?

  private struct Claim {
    let daemon: Daemon
    let host: String
    let deviceId: DeviceId
    let keyHash: String
  }

  init(
    _ reason: PairingReason, vault: any KeyVault, identities: any IdentityStore,
    transport: @escaping @Sendable (String) -> (any Transport)?, clock: any Clock<Duration>,
    now: @escaping @Sendable () -> Date,
    onDone: @escaping @MainActor (Identity, DeviceId?) async throws -> Void
  ) {
    self.reason = reason
    self.vault = vault
    self.identities = identities
    self.transport = transport
    self.clock = clock
    self.now = now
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
    step = .claiming
    do {
      try await claim(code, transport, name: deviceName, kind: kind)
    } catch { fail(error) }
  }

  private func claim(
    _ code: PairingCode, _ transport: any Transport, name: String, kind: DeviceKind
  ) async throws {
    // The code is spent only at the host that owns the key in it.
    let daemonPub = try await Daemon.hello(transport)
    guard code.names(daemonPub) else { throw PairingFailure.wrongKey }
    let old = try identities.load()
    let signer =
      try reason == .afterRestore ? vault.signers().device : vault.makeDeviceKey()
    let approval = try vault.makeApprovalKey()
    let body = PairingClaim(
      code: code.code, daemonKeyHash: code.daemonKeyHash, name: name, deviceKind: kind,
      signPub: signer.publicKey, approvePub: approval.publicKey,
      approveKeyKind: vault.approvalKeyKind,
      rePair: reason == .afterRestore
        ? old.map { PairingClaim.RePair(deviceId: $0.deviceId, epoch: $0.epoch) } : nil)
    let daemon = Daemon(
      transport: transport, signer: signer, deviceId: signer.keyId, daemonPub: daemonPub, now: now)
    let answer: PairCompleteAnswer = try await daemon.call(
      "POST", "/pair/complete", try signed(body, by: signer))
    // The digits are worked out here; the ones in the answer must be the same.
    guard let deviceId = answer.deviceId, answer.daemonPub == daemonPub,
      let digits = Wire.sixDigits(daemonPub: daemonPub, signPub: signer.publicKey),
      answer.sixDigits == digits
    else { throw PairingFailure.wrongKey }
    claim = Claim(
      daemon: daemon, host: code.host, deviceId: deviceId, keyHash: code.daemonKeyHash)
    step = .match(digits: digits)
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
      let reply = PairingReply(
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
    // From here the daemon knows the new keys. The old ones end now and not before.
    let old = try identities.load()
    try vault.keepNewKeys()
    var identity = Identity(
      host: claim.host, daemonPub: status.daemonPub, deviceId: status.deviceId,
      epoch: status.epoch)
    if reason != .first, let old {
      identity.auditN = old.auditN
      identity.auditHash = old.auditHash
    }
    try identities.save(identity)
    try await onDone(identity, reason == .first ? nil : old?.deviceId)
    step = .done
  }

  private func fail(_ error: any Error) {
    if reason == .first { try? vault.destroy() } else { try? vault.dropNewKeys() }
    claim = nil
    step = .failed(Self.failure(error))
  }

  private static func failure(_ error: any Error) -> PairingFailure {
    switch error {
    case let failure as PairingFailure: failure
    case KeyVaultError.noBiometry: .noFaceID
    case DaemonError.notVerified: .wrongKey
    case DaemonError.refused(let body), DaemonError.unsigned(let body):
      body.code == .notFound ? .declined : .refused
    case is TransportError, DaemonError.down: .unreachable
    default: .refused
    }
  }

  /// The owner left the screen before the end.
  public func cancel() async {
    switch step {
    case .match: await answer(match: false)
    case .claiming: fail(PairingFailure.declined)
    default: break
    }
  }
}
