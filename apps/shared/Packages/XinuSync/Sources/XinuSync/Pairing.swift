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
  /// The daemon came back from a backup with a new key, and proved with the secret of this device that it is the same
  /// one. The device signs with the key it had and gets a new approval key. Outbox, ledger and audit head stay, the
  /// mirror goes, and nothing goes out by itself. The code that was scanned decides between this and `newKeys`.
  case afterRestore
  /// The Mac whose code was scanned proved nothing and was told nothing. The owner pairs with it all the same, as a new
  /// device that brings nothing: only their unsent words stay here, to be copied (R-544).
  case anotherMac

  /// The Mac has another key than the one before.
  var isMove: Bool { [.afterRestore, .anotherMac].contains(self) }
}

public enum PairingFailure: Error, Equatable {
  case notACode
  /// The host that answered is not the one whose code was scanned.
  case wrongKey
  /// This device belongs to a Mac already. Unpair first.
  case alreadyPaired
  case unreachable
  /// Declined on one of the two screens, or the time ran out.
  case declined
  /// The code is not that of the bot that this device was invited to, or that bot has its owner already.
  case notInvited
  /// The bot has an owner and no recovery key yet, so no new device can show that it is theirs.
  case noRecoveryKey
  case noFaceID
  case tooOld(LinkState.TooOld)
  case refused
}

/// What the pairing asks of the device as it was before.
struct FormerMac: Sendable {
  /// How many messages stay here until the owner sends them.
  let waiting: @Sendable () async -> Int
  /// How many texts are here that did not go out and will not by themselves: what stands in a field, and messages that
  /// were refused or came too late.
  let unsent: @Sendable () async -> Int
  let answers: @Sendable () async -> Bool
  let pause: @Sendable () async throws -> Void
}

/// Pairs this device with the daemon whose code was scanned. Until both screens have said yes no key counts, and any
/// other end removes what was made here.
@MainActor @Observable
public final class Pairing {
  public enum Step: Equatable {
    /// Somebody else runs the computer, and what that means comes before everything else (R-255).
    case notice(HostedNotice)
    case scan, claiming
    /// The code names another Mac than the one this device belongs to, and that Mac could not prove that it is the same
    /// one come back from a backup. It was told nothing, and the owner decides whether this device begins anew there.
    case unproven
    case match(digits: String)
    /// The bot lies with somebody else and has an owner. Only the recovery key shows that this is them (R-252).
    case recovery(RecoveryFault?)
    /// This side said yes; the Mac has not yet.
    case waiting
    case done
    case failed(PairingFailure)
  }

  public enum RecoveryFault: Error, Equatable {
    /// Something was typed that is no key.
    case typing
    /// A key, and not the one of this bot.
    case other
  }

  public private(set) var step: Step
  /// Who runs the computer, when that is somebody else. Nil: the owner's own Mac.
  public private(set) var host: String?
  public private(set) var reason: PairingReason
  /// After a restore: the messages that wait here, and whether the earlier Mac still answers.
  public private(set) var waiting = 0
  public private(set) var earlier = EarlierMac.quiet
  /// Beside the messages that wait: the texts that nobody sent. Both would go with this pairing.
  public private(set) var unsent = 0
  /// The same Mac signs with another key than the one this device knows.
  public private(set) var hasNewSigningKey = false

  /// From the one who runs the computer. Only the code of that bot is taken then.
  @ObservationIgnored private let invitation: Invitation?
  /// The new device has to show that it is the owner's.
  @ObservationIgnored private var needsRecovery = false
  @ObservationIgnored private var hasReadNotice = false
  @ObservationIgnored private var digits = ""
  @ObservationIgnored private let vault: any KeyVault
  /// The pairing that gets new keys. Nil for the first one.
  @ObservationIgnored private let current: Identity?
  @ObservationIgnored private let former: FormerMac?
  /// So long the digits wait for the earlier Mac to answer.
  private static let patience: Duration = .seconds(3)
  @ObservationIgnored private var looking: Task<Void, Never>?
  @ObservationIgnored private let transport: Ways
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
  /// Ways that hear of another network. Nobody else listens before there is a workspace.
  @ObservationIgnored private var listening: [Task<Void, Never>] = []
  @ObservationIgnored private var ways: [any Transport] = []
  /// Ends the question that is on its way, so that it is asked again over the new network.
  @ObservationIgnored private var askAgain: (() -> Void)?

  /// A code that was read, and who shall be named there.
  private struct Offer {
    let code: PairingCode
    let place: HostPlace
    let transport: any Transport
    let name: String
    let kind: DeviceKind
  }

  private struct Claim {
    /// Over the link this goes with the key of the code, which no longer counts once both sides have said yes.
    let daemon: Daemon
    /// The same host as the paired device reaches it, with its own key.
    let paired: Daemon
    let place: HostPlace
    let deviceId: DeviceId
    let keyHash: String
    let hostSignPub: String?
  }

  init(
    _ reason: PairingReason, invitation: Invitation? = nil, current: Identity?,
    former: FormerMac?, vault: any KeyVault,
    transport: @escaping Ways, clock: any Clock<Duration>,
    now: @escaping @Sendable () -> Date,
    onKeys: @escaping @MainActor (Pairing, KeyRef) throws -> Void,
    onFailed: @escaping @MainActor (KeyRef) -> Void,
    onDone: @escaping @MainActor (Pairing, Identity) async throws -> Void
  ) {
    self.reason = reason
    self.invitation = invitation
    host = invitation?.operatorName
    step = invitation.map { .notice(HostedNotice(host: $0.operatorName)) } ?? .scan
    self.current = current
    self.former = former
    self.vault = vault
    self.transport = transport
    self.clock = clock
    self.now = now
    self.onKeys = onKeys
    self.onFailed = onFailed
    self.onDone = onDone
  }

  public func again() {
    switch step {
    case .failed: break
    case .unproven: closeWays()
    default: return
    }
    offer = nil
    (waiting, unsent) = (0, 0)
    step = .scan
  }

  /// The person knows who runs the computer, and goes on. What they sign of it comes once this device is paired.
  public func hasRead() {
    guard case .notice = step else { return }
    hasReadNotice = true
    step = claim == nil ? .scan : .match(digits: digits)
  }

  /// Takes the text the camera read. No link, picture or clipboard leads here.
  public func scanned(_ text: String, deviceName: String, kind: DeviceKind = .phone) async {
    guard step == .scan else { return }
    guard let code = PairingCode(scanned: text), let place = code.place,
      let transport = transport(
        place, LinkKeys.secret(ofCode: bytes(ofBase64url: code.code) ?? Data()))
    else {
      step = .failed(.notACode)
      return
    }
    // Before a word goes to anybody.
    guard invitation?.names(code) ?? true else {
      step = .failed(.notInvited)
      return
    }
    step = .claiming
    // The code decides what this is. An earlier one may have been of another Mac.
    if current != nil { reason = .newKeys }
    // Nobody else gets a word, a greeting included, unless it could be the same Mac after a restore. That one is asked
    // for its proof before it hears who this is.
    listen(to: transport)
    let offer = Offer(
      code: code, place: place, transport: transport, name: deviceName, kind: kind)
    guard current.map({ code.names($0.daemonPub) || $0.gaveSecret == true }) ?? true else {
      await askTheOwner(about: offer)
      return
    }
    await claim(offer)
  }

  /// The way out may also be to unpair, and the owner knows first what that takes along.
  private func askTheOwner(about offer: Offer) async {
    self.offer = offer
    if let former { (waiting, unsent) = await (former.waiting(), former.unsent()) }
    step = .unproven
  }

  /// The Mac proved nothing, and the owner wants this device there all the same: as a new one, that brings nothing.
  public func goOnAsNewDevice() async {
    guard step == .unproven, let offer else { return }
    reason = .anotherMac
    await claim(offer)
  }

  private func listen(to way: any Transport) {
    ways.append(way)
    let changes = way.pathChanges
    listening.append(
      Task { [weak self] in for await _ in changes { self?.askAgain?() } })
  }

  private func closeWays() {
    for task in listening { task.cancel() }
    for way in ways { way.close() }
    (listening, ways) = ([], [])
  }

  /// The app is in front again. The connection from before may be dead without a word.
  func woke() {
    for way in ways { way.woke() }
    askAgain?()
  }

  /// For what may be asked twice. A change of the network ends the wait for an answer that may never come.
  private func ask<T: Sendable>(
    twice: Bool = false, _ question: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    let asked = Task { try await question() }
    var isCut = false
    askAgain = {
      isCut = true
      asked.cancel()
    }
    defer { askAgain = nil }
    do {
      return try await withTaskCancellationHandler {
        try await asked.value
      } onCancel: {
        asked.cancel()
      }
    } catch  where isCut {
      guard twice, !isOver else { throw TransportError.hostSilent }
      return try await question()
    }
  }

  private func claim(_ offer: Offer) async {
    step = .claiming
    self.offer = offer
    do { try await claimed(offer) } catch {
      closeWays()
      fail(error)
    }
  }

  private func claimed(_ offer: Offer) async throws {
    let (code, place, transport) = (offer.code, offer.place, offer.transport)
    // The code is spent only at the host that owns the key in it.
    let hello = try await ask(twice: true) { try await Daemon.hello(transport) }
    let daemonPub = hello.daemonPub
    guard code.names(daemonPub) else { throw PairingFailure.wrongKey }
    if let side = hello.tooOld { throw DaemonError.tooOld(side) }
    var before: Identity?
    if let current, reason != .anotherMac, current.daemonPub != daemonPub {
      let isProven = try await proves(transport, daemonPub, that: current)
      try checkOwnerIsHere()
      guard isProven else { return await askTheOwner(about: offer) }
      (reason, before) = (.afterRestore, current)
    }
    try checkOwnerIsHere()
    // Asked now, so that the answer is here before the owner can say yes to a second Mac.
    if before != nil, let former { look(at: former) }
    let keys =
      (reason == .newKeys ? current.map { KeyRef(for: $0.pairing) } : nil)
      ?? KeyRef(with: daemonPub)
    try onKeys(self, keys)
    self.keys = keys
    let signer: any DeviceSigner
    if let before {
      try vault.carry(from: before.keys, to: keys)
      signer = try vault.signers(keys).device
    } else {
      signer = try vault.makeDeviceKey(keys)
    }
    let approval = try vault.makeApprovalKey(keys)
    // A host with a name has no use for a link key, and one from before the link refuses what it does not know.
    var linkPub: String?
    if case .link = place { linkPub = try vault.makeLinkKey(keys) }
    guard let kind = PairingBody.DeviceKind(rawValue: offer.kind.rawValue) else {
      throw PairingFailure.refused
    }
    let body = PairingBody(
      code: code.code, daemonKeyHash: code.daemonKeyHash, name: offer.name, deviceKind: kind,
      signPub: signer.publicKey, approvePub: approval.publicKey,
      linkPub: linkPub,
      approveKeyKind: PairingBody.ApproveKeyKind(rawValue: vault.approvalKeyKind),
      rePair: before.map { RePair(deviceId: $0.deviceId, epoch: $0.epoch) })
    let now = now
    let speaks = { (way: any Transport) in
      Daemon(
        transport: way, signer: signer, deviceId: signer.keyId, daemonPub: daemonPub,
        spoken: Spoken(max: hello.protocol.max), now: now)
    }
    let daemon = speaks(transport)
    let answer: PairCompleteAnswer = try await daemon.call(
      "POST", "/pair/complete", try signed(body, by: signer))
    try checkOwnerIsHere()
    // The digits are worked out here; the ones in the answer must be the same.
    guard let deviceId = answer.deviceId, answer.daemonPub == daemonPub,
      let digits = Wire.sixDigits(daemonPub: daemonPub, signPub: signer.publicKey),
      answer.sixDigits == digits
    else { throw PairingFailure.wrongKey }
    // Over a name there is one way, and it is the same.
    var paired = daemon
    if case .link = place {
      guard let own = self.transport(place, try vault.linkSecret(keys)) else {
        throw PairingFailure.refused
      }
      listen(to: own)
      paired = speaks(own)
    }
    if before != nil, let former {
      waiting = await former.waiting()
      await hearEarlier()
      try checkOwnerIsHere()
    }
    hasNewSigningKey =
      reason == .newKeys && current?.hostSignPub != nil && code.hostSignPub != nil
      && current?.hostSignPub != code.hostSignPub
    claim = Claim(
      daemon: daemon, paired: paired, place: place, deviceId: deviceId, keyHash: code.daemonKeyHash,
      hostSignPub: code.hostSignPub)
    self.digits = digits
    try await look(whoRuns: answer)
  }

  /// The six digits come only after the person knows whose computer it is.
  private func look(whoRuns answer: PairCompleteAnswer) async throws {
    let isHosted = answer.hosted == true
    let isFresh = answer.fresh == true
    if let claim, invitation != nil, !(isHosted && isFresh) {
      // The one who opened that window stood at another bot. Nobody is paired with it.
      try? await tell(
        claim,
        signed(
          PairingAnswer(deviceId: claim.deviceId, daemonKeyHash: claim.keyHash, match: false),
          by: claim.daemon.signer))
      throw PairingFailure.notInvited
    }
    guard isHosted else {
      step = .match(digits: digits)
      return
    }
    needsRecovery = !isFresh
    let name = answer.operatorName ?? invitation?.operatorName ?? ""
    guard !name.isEmpty else { throw PairingFailure.refused }
    host = name
    step = hasReadNotice ? .match(digits: digits) : .notice(HostedNotice(host: name))
  }

  private func look(at former: FormerMac) {
    looking?.cancel()
    looking = Task { [weak self] in
      guard await former.answers(), !Task.isCancelled else { return }
      self?.earlier = .answers
    }
  }

  /// Waits a moment for the answer of the earlier Mac. One that comes later still shows, and after the move
  /// `EarlierMacWatch` asks again.
  private func hearEarlier() async {
    let (heard, finish) = AsyncStream<Void>.makeStream()
    let asked = Task { [looking] in
      await looking?.value
      finish.finish()
    }
    let limit = Task { [clock] in
      try? await clock.sleep(for: Self.patience)
      finish.finish()
    }
    for await _ in heard {}
    limit.cancel()
    asked.cancel()
  }

  /// The one button beside "Your earlier Mac still answers".
  public func pauseEarlier() async {
    guard let former, earlier.takesPause else { return }
    earlier = .pausing
    do {
      try await former.pause()
      earlier = .paused
    } catch { earlier = .after(error) }
  }

  /// Whether the daemon holds the secret that this device gave to the one before it. Nothing in the question says who
  /// asks.
  private func proves(
    _ transport: any Transport, _ daemonPub: String, that before: Identity
  ) async throws -> Bool {
    let secret = try vault.continuitySecret(before.keys)
    do {
      return try await ask(twice: true) {
        try await Daemon.isSuccessor(transport, daemonPub: daemonPub, secret: secret)
      }
    } catch let error as DaemonError where Self.neverHeardOf(error) { return false }
  }

  /// A daemon that does not know the question cannot have come from a backup that holds the answer.
  private static func neverHeardOf(_ error: DaemonError) -> Bool {
    switch error {
    case .refused(let body), .unsigned(let body):
      [.unsupported, .notFound, .unauthenticated].contains(body.code)
    default: false
    }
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
      if needsRecovery {
        step = .recovery(nil)
        return
      }
      try await finish(claim, waitForTheMac(claim))
      closeWays()
    } catch {
      closeWays()
      fail(error)
    }
  }

  /// The recovery key as the person types it from their paper. It stays here: what goes out answers one question of the
  /// host and is worth nothing for another.
  public func prove(typed: String) async {
    guard case .recovery = step, let claim else { return }
    guard let key = try? RecoveryKey(typed: typed), let bundle = try? key.derive() else {
      step = .recovery(.typing)
      return
    }
    step = .waiting
    do {
      let asked = try await proof(claim, nil)
      if asked.needed {
        guard let challenge = asked.challenge, let macKey = bytes(ofBase64url: bundle.macKey) else {
          throw PairingFailure.refused
        }
        let answer = try recoveryProof(
          macKey, challenge: challenge, daemonKeyHash: claim.keyHash,
          signPub: claim.daemon.signer.publicKey)
        guard try await !proof(claim, answer).needed else {
          step = .recovery(.other)
          return
        }
      }
      try await finish(claim, waitForTheMac(claim))
      closeWays()
    } catch let error as DaemonError where Self.isAnotherKey(error) {
      step = .recovery(.other)
    } catch {
      closeWays()
      fail(error)
    }
  }

  private struct RecoveryWord: Encodable {
    var v = 1
    var kind = "recovery_proof"
    let daemonKeyHash, signPub: String
    let proof: String?
  }

  private func proof(_ claim: Claim, _ proof: String?) async throws -> RecoveryProofAnswer {
    let signer = claim.daemon.signer
    let word = RecoveryWord(
      daemonKeyHash: claim.keyHash, signPub: signer.publicKey, proof: proof)
    let request = RecoveryProofRequest(
      signPub: signer.publicKey, proof: proof,
      signature: try signer.sign(Data(try canonicalJson(word).utf8)))
    return try await ask(twice: proof == nil) {
      try await claim.daemon.call("POST", "/recovery/proof", request)
    }
  }

  private static func isAnotherKey(_ error: DaemonError) -> Bool {
    switch error {
    case .refused(let body), .unsigned(let body): body.code == .unauthenticated
    default: false
    }
  }

  /// The Mac takes one answer. When the word that it did gets lost, the next try is refused, and that is as good.
  private func tell(_ claim: Claim, _ answer: SignedPairing) async throws {
    for isLast in [false, false, false, true] {
      do {
        let daemon = claim.daemon
        let _: PairCompleteAnswer = try await ask {
          try await daemon.call("POST", "/pair/complete", answer)
        }
        return
      } catch TransportError.notListed {
        // The Mac has said yes or no already, and with that the code ended.
        return
      } catch  where !isLast && (error is TransportError || error as? DaemonError == .down) {
      } catch DaemonError.refused(let body) where body.code == .conflict { return }
      try await clock.sleep(for: .seconds(1))
    }
  }

  private func waitForTheMac(_ claim: Claim) async throws -> PairStatus {
    let end = now().addingTimeInterval(300)
    var daemon = claim.daemon
    var isOwn = false
    while now() < end {
      try checkOwnerIsHere()
      do {
        let asked = daemon
        let status: PairStatus = try await ask { try await asked.get("/pair/status") }
        guard status.daemonPub == claim.daemon.daemonPub else { throw PairingFailure.wrongKey }
        // The same key may have been paired in an earlier try, with other keys beside it. This one came to nothing then.
        guard status.deviceId == claim.deviceId else { throw PairingFailure.declined }
        return status
      } catch DaemonError.refused(let body) where body.code == .pairingPending {
      } catch DaemonError.unsigned(let body) where body.code == .pairingPending {
      } catch TransportError.notListed {
        // The key of the code counts no longer. If the Mac said yes, the key of this device does.
        guard !isOwn else { throw PairingFailure.declined }
        (daemon, isOwn) = (claim.paired, true)
        continue
      } catch  where error is TransportError || error as? DaemonError == .down {}
      try await clock.sleep(for: .seconds(1))
    }
    throw PairingFailure.declined
  }

  private func finish(_ claim: Claim, _ status: PairStatus) async throws {
    try checkOwnerIsHere()
    guard let keys else { throw PairingFailure.declined }
    var identity = Identity(
      place: claim.place, daemonPub: status.daemonPub, deviceId: status.deviceId,
      epoch: status.epoch, keys: keys)
    if let current, reason != .anotherMac {
      identity.keep(of: current)
    }
    identity.hostSignPub =
      claim.hostSignPub ?? (reason == .newKeys ? current?.hostSignPub : nil)
    if reason == .afterRestore, let current, earlier != .paused {
      identity.earlier = EarlierPairing(
        current, linkSecret: try? vault.linkSecret(current.keys), since: now().millis)
    }
    // Nothing but the notice is shown until it is signed.
    if let host { (identity.awaitsNotice, identity.hostedBy) = (true, host) }
    try await onDone(self, identity)
    step = .done
  }

  private func checkOwnerIsHere() throws {
    if isOver { throw PairingFailure.declined }
  }

  private func fail(_ error: any Error) {
    if let keys { onFailed(keys) }
    (claim, keys, offer) = (nil, nil, nil)
    looking?.cancel()
    (waiting, unsent, earlier, hasNewSigningKey) = (0, 0, .quiet, false)
    (needsRecovery, digits) = (false, "")
    if invitation == nil { (host, hasReadNotice) = (nil, false) }
    step = .failed(Self.failure(error))
  }

  private static func failure(_ error: any Error) -> PairingFailure {
    switch error {
    case let failure as PairingFailure: failure
    case KeyVaultError.noBiometry: .noFaceID
    case DaemonError.notVerified: .wrongKey
    case DaemonError.tooOld(let side): .tooOld(side)
    case DaemonError.refused(let body), DaemonError.unsigned(let body):
      if body.details?["reason"] == .string("no_recovery_key") {
        .noRecoveryKey
      } else {
        body.code == .notFound ? .declined : .refused
      }
    // The code was used, or its time ran out.
    case TransportError.notListed: .declined
    case is TransportError, DaemonError.down: .unreachable
    default: .refused
    }
  }

  /// The owner left the screen before the end.
  public func cancel() async {
    // The notice of a bot that has claimed already comes in the place of its digits.
    if case .notice = step, claim != nil { step = .match(digits: digits) }
    if case .match = step { await answer(match: false) }
    abandon()
  }

  /// Ends it here without a word to anybody.
  func abandon() {
    isOver = true
    looking?.cancel()
    closeWays()
  }
}
