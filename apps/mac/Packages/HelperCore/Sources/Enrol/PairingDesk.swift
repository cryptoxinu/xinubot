import Foundation
import XinuProtocol
import XinuSigning

/// How the pairing that the window shows is going.
public enum PairingStage: Sendable, Equatable {
  /// No code was asked for yet, or it is being made.
  case none
  case code(PairingBegun)
  /// A device has claimed the code, which is worth nothing from then on. Both screens show six digits.
  case compare
  case done(name: String)
  /// Why it ended without a new device.
  case ended(String)

  /// Something can still come of it.
  public var isOpen: Bool {
    switch self {
    case .code, .compare: true
    case .none, .done, .ended: false
    }
  }
}

/// The epoch that a first pairing stores. Nil when this Mac has one already.
func firstEpoch(_ state: StateBox, _ daemon: any DaemonCalling) async throws -> Int? {
  guard state.now.epoch == nil else { return nil }
  return try await (daemon.call(.daemonStatus, Nothing()) as DaemonStatus).epoch
}

/// Pairing by a code (rules 12 and 14). The code lives in memory only.
public actor PairingDesk {
  /// One pairing, from its code to its end. What belongs to an earlier one changes nothing in it.
  private struct Current {
    let id = UUID()
    let daemon: any DaemonCalling
    /// The daemon's name for this one attempt.
    var pairingId: PairingId?
    var stage = PairingStage.none
    /// The question at the Mac and what follows from it, once a device has claimed the code.
    var asking: Task<Bool, any Error>?
  }

  /// The daemon stops waiting for `local_auth` after 120 seconds. Ending first leaves both sides with the same answer.
  static let patience: Double = 115
  /// The bytes of a one-time code. A phone takes no other text for one.
  private static let codeLength = 16

  private let state: StateBox
  private let secrets: Secrets
  private let prompts: any OwnerPrompts
  private let clock: any HostClock
  private let isLocked: @Sendable () -> Bool
  private let wantsEnclave: Bool
  /// How a phone finds this Mac. Nil where the daemon knows it itself.
  private let place: @Sendable () throws -> LinkPlace?
  /// Signs what this Mac itself says. A phone gets its public half with the code.
  private let signer: (any HostSigning)?
  private var current: Current?
  /// What was stored before the new device answered.
  private var stored = false

  /// `wantsEnclave` is true in a release: an approval key made in software is then refused.
  public init(
    state: StateBox, secrets: Secrets, prompts: any OwnerPrompts, clock: any HostClock,
    wantsEnclave: Bool, place: @escaping @Sendable () throws -> LinkPlace? = { nil },
    signer: (any HostSigning)? = nil, isLocked: @escaping @Sendable () -> Bool
  ) {
    self.state = state
    self.secrets = secrets
    self.prompts = prompts
    self.clock = clock
    self.wantsEnclave = wantsEnclave
    self.place = place
    self.signer = signer
    self.isLocked = isLocked
  }

  /// Only the window of the app calls this. It takes the place of the attempt before it, whose question closes.
  public func open(_ daemon: any DaemonCalling) async throws -> PairingBegun {
    guard !isLocked() else { throw Self.locked }
    let link = try place()
    if let before = current { await end(before, "Another code took its place.") }
    let new = Current(daemon: daemon)
    current = new
    var begun: PairingBegun = try await daemon.call(
      .daemonPairingBegin, PairingBeginParams(link: link))
    // The window may be gone and the Mac locked by now.
    guard current?.id == new.id, !isLocked() else {
      if current?.id == new.id { current?.stage = .ended(Self.wasLocked) }
      await Self.cancel(begun.pairingId, daemon)
      throw isLocked() ? Self.locked : HelperFailure(.conflict, "The window was closed.")
    }
    current?.pairingId = begun.pairingId
    do { begun.qr = try text(of: begun, link) } catch {
      // The daemon has opened its code already, so it must hear that nobody will scan it.
      current?.stage = .ended("The code could not be made.")
      await Self.cancel(begun.pairingId, daemon)
      throw error
    }
    current?.stage = .code(begun)
    return begun
  }

  /// What the phone reads. This Mac writes it itself, and the daemon gives only the one-time code: the keys in it are
  /// those that the phone will trust, and a daemon that was taken over must not name one of its own. The name of a Mac
  /// that is found without the link is known to the daemon alone, and leads to nobody without the key beside it.
  private func text(of begun: PairingBegun, _ link: LinkPlace?) throws -> String {
    guard bytes(ofBase64url: begun.code)?.count == Self.codeLength else {
      throw HelperFailure(.toolFailed, "the daemon gave no code")
    }
    let own = base64url(try secrets.identity().publicKey.x963Representation)
    var text: JSONObject = [
      "v": .integer(1), "code": .string(begun.code),
      "daemonKeyHash": .string(daemonKeyHash(of: own)),
    ]
    if let link {
      text["link"] = try jsonValue(link)
    } else {
      let given = try? JSONDecoder().decode(JSONValue.self, from: Data(begun.qr.utf8))
      guard case .string(let host)? = given?.fields["host"], !host.isEmpty else {
        throw HelperFailure(.toolFailed, "the daemon named no place for this Mac")
      }
      text["host"] = .string(host)
    }
    if let key = try signingKey() { text["hostSign"] = .string(base64url(key)) }
    return try canonicalJson(.object(text))
  }

  /// The way out when that key cannot be read. The window calls it once the owner has said so, and no daemon can.
  public func replaceSigningKey() throws {
    guard !isLocked() else { throw Self.locked }
    try signer?.replaceUnreadable()
  }

  /// Compressed, so that the code stays easy to scan. A Mac without a Secure Enclave has none, and the phone knows then
  /// that nothing the daemon says of this Mac's keys is proven.
  private func signingKey() throws -> Data? {
    do { return try signer?.publicKey().compressedRepresentation } catch let error as HelperFailure
      where error.code == .vaultUnavailable
    { return nil }
  }

  /// How it stands now. The window asks every second, so a code that is over, or a Mac that was locked, shows at once.
  public func look() async -> PairingStage {
    guard let current else { return .none }
    if case .code(let begun) = current.stage {
      if isLocked() {
        await end(current, Self.wasLocked)
      } else if begun.expiresAt <= clock.millis() {
        await end(current, "The code is no longer good.")
      }
    }
    return self.current?.stage ?? .none
  }

  /// The window was closed. A device that has already claimed the code has a window of its own and goes on.
  public func close() async {
    guard let current else { return }
    if case .code = current.stage { await end(current, "The window was closed.") }
    if self.current?.id == current.id && self.current?.stage.isOpen != true { self.current = nil }
  }

  /// The channel to this daemon has ended, and with it the code and the question about its device.
  func lost(_ daemon: any DaemonCalling) {
    guard let current, current.daemon as AnyObject === daemon as AnyObject else { return }
    if current.stage.isOpen { self.current?.stage = .ended("Xinu Bot ended meanwhile.") }
    current.asking?.cancel()
  }

  /// The daemon has ended this one, as when the phone said no. Its question closes, and nothing of it stays stored.
  func cancelled(_ id: PairingId) async {
    guard let now = current, now.pairingId == id, now.stage.isOpen else { return }
    current?.stage = .ended("The device was not paired.")
    now.asking?.cancel()
    _ = await now.asking?.result
  }

  private static let wasLocked = "The Mac was locked."

  /// Ends one attempt here and at the daemon. A question that is still open closes, and nothing of it stays stored.
  private func end(_ which: Current, _ why: String) async {
    guard let now = current, now.id == which.id, now.stage.isOpen else { return }
    current?.stage = .ended(why)
    now.asking?.cancel()
    if let id = now.pairingId { await Self.cancel(id, now.daemon) }
    _ = await now.asking?.result
  }

  /// It names the attempt, so that no other one ends with it, not even one of the same device.
  private static func cancel(_ id: PairingId, _ daemon: any DaemonCalling) async {
    // Also when the window has gone, which cancels its task.
    await Task {
      let _: Done? = try? await daemon.call(
        .daemonPairingCancel, PairingCancelParams(pairingId: id))
    }.value
  }

  /// `local_auth` with the purpose `pair`. True once both screens were confirmed and the key is active.
  func confirm(_ p: PairPurpose, _ daemon: any DaemonCalling) async throws -> Bool {
    guard !isLocked() else { throw Self.locked }
    let body = try check(p)
    let pairing = current?.id
    // The daemon took the code with this claim, so nobody is asked to scan it any more.
    current?.stage = .compare
    stored = false
    let asking = Task { try await claimed(p, body, daemon) }
    current?.asking = asking
    do {
      let isPaired = try await withTaskCancellationHandler {
        try await asking.value
      } onCancel: {
        asking.cancel()
      }
      show(
        isPaired ? .done(name: shownName(body.name)) : .ended("The device was not paired."), pairing
      )
      return isPaired
    } catch {
      let isLocked = (error as? HelperFailure)?.code == .hostLocked
      show(.ended(isLocked ? Self.wasLocked : "The device was not paired."), pairing)
      throw error is CancellationError
        ? HelperFailure(.conflict, "this pairing has ended") : error
    }
  }

  private func show(_ stage: PairingStage, _ pairing: UUID?) {
    if let pairing, current?.id == pairing, current?.stage.isOpen == true { current?.stage = stage }
  }

  private func claimed(_ p: PairPurpose, _ body: PairingBody, _ daemon: any DaemonCalling)
    async throws -> Bool
  {
    guard let digits = sixDigits(daemonPub: p.daemonPub, signPub: body.signPub) else {
      throw HelperFailure(.badSignature, "the key of the device is not a key")
    }
    let id = body.approvePub.flatMap(keyId(of:))
    do {
      let agreed = try await within(seconds: Self.patience, clock) {
        try await self.agree(p, body, id, digits, daemon)
      }
      if !agreed { try drop(p.deviceId, id) }
      return agreed
    } catch {
      try drop(p.deviceId, id)
      throw error
    }
  }

  private static let locked = HelperFailure(.hostLocked, "the Mac is locked")

  private func agree(
    _ p: PairPurpose, _ body: PairingBody, _ id: String?, _ digits: String,
    _ daemon: any DaemonCalling
  ) async throws -> Bool {
    let deviceId = p.deviceId
    let question = OwnerQuestion.pair(
      name: shownName(body.name), kind: body.deviceKind.rawValue, digits: digits,
      canApprove: body.approvePub != nil)
    guard try await prompts.confirm(question) else { return false }
    try Task.checkCancellation()
    guard !isLocked() else { throw Self.locked }
    // The lock is watched until the decision is final, so also while the new device is waited for.
    let (state, isLocked) = (state, isLocked)
    let first = try await whileUnlocked(clock, isLocked) { try await firstEpoch(state, daemon) }
    try state.change { state in
      guard state.devices[deviceId] == nil, id.map({ state.keys[$0] == nil }) ?? true else {
        throw HelperFailure(.conflict, "this device was stored meanwhile")
      }
      state.devices[deviceId] = .init(
        name: body.name, kind: body.deviceKind.rawValue, signPub: body.signPub)
      if let id, let pub = body.approvePub {
        state.keys[id] = .init(deviceId: deviceId, pub: pub, state: .pending, way: .host)
      }
    }
    stored = true
    let answer: PairingConfirmed = try await whileUnlocked(clock, isLocked) {
      try await daemon.call(
        .daemonPairingConfirm, PairingConfirmParams(pairingId: p.pairingId, keyId: id))
    }
    // Until this side has written it, the daemon has not either, and it takes a refusal for a no.
    try Task.checkCancellation()
    guard !isLocked() else { throw Self.locked }
    guard answer.state == .active else { return false }
    return try state.change { state in
      guard state.devices[deviceId]?.revoked == false else { return false }
      if let id {
        guard state.keys[id]?.state == .pending else { return false }
        state.keys[id]?.state = .active
      }
      state.epoch = state.epoch ?? first
      return true
    }
  }

  /// Removes what was pending. What was revoked meanwhile keeps its record.
  private func drop(_ deviceId: String, _ id: String?) throws {
    guard stored else { return }
    try state.change { state in
      if let id, state.keys[id]?.state == .pending { state.keys[id] = nil }
      if state.devices[deviceId]?.revoked == false { state.devices[deviceId] = nil }
    }
  }

  private func check(_ p: PairPurpose) throws -> PairingBody {
    let body: PairingBody
    do {
      body = try parseCanonical(p.request.body, as: PairingBody.self, whole: true)
    } catch {
      throw HelperFailure(.badSignature, "the signed text is not of the known form")
    }
    guard
      verifySignature(p.request.body, p.request.signature, body.signPub)
    else { throw HelperFailure(.badSignature, "the signature does not check") }
    let own = base64url(try secrets.identity().publicKey.x963Representation)
    guard p.daemonPub == own, body.daemonKeyHash == daemonKeyHash(of: own) else {
      throw HelperFailure(.approvalMismatch, "this is not the key of this Mac")
    }
    guard case .code(let code)? = current?.stage, code.pairingId == p.pairingId,
      code.code == body.code, code.expiresAt > clock.millis()
    else {
      throw HelperFailure(.approvalMismatch, "no such code is open")
    }
    switch body.deviceKind {
    case .phone: break
    case .cli, .node:
      guard body.approvePub == nil else {
        throw HelperFailure(.policyBlocked, "a device of this kind cannot approve")
      }
    default: throw HelperFailure(.policyBlocked, "a device of this kind is not paired by a code")
    }
    if let pub = body.approvePub {
      guard body.approveKeyKind == .enclave || !wantsEnclave else {
        throw HelperFailure(.policyBlocked, "the approval key is not kept in hardware")
      }
      guard let id = keyId(of: pub), pub != body.signPub else {
        throw HelperFailure(.badSignature, "the approval key is not a key of its own")
      }
      guard state.now.keys[id] == nil else {
        throw HelperFailure(.deviceRevoked, "this approval key was used before")
      }
    }
    guard state.now.devices[p.deviceId] == nil else {
      throw HelperFailure(.conflict, "this device id is taken")
    }
    return body
  }
}
