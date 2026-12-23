import Foundation
import XinuProtocol
import XinuSigning

/// The body that a new device signs to claim a code (L02).
struct PairingBody: Codable, Sendable, Equatable {
  struct RePair: Codable, Sendable, Equatable {
    let deviceId: String
    let epoch: Int
  }
  let v: Int
  let kind: String
  let code: String
  let daemonKeyHash: String
  let name: String
  let deviceKind: DeviceKind
  let signPub: String
  let approvePub: String?
  let approveKeyKind: String?
  let rePair: RePair?
}

/// Pairing by a code (rules 12 and 14). The code lives in memory only.
public actor PairingDesk {
  /// The daemon stops waiting for `local_auth` after 120 seconds. Ending first leaves both sides with the same answer.
  static let patience: Double = 115

  private let state: StateBox
  private let secrets: Secrets
  private let prompts: any OwnerPrompts
  private let clock: any HostClock
  private let isLocked: @Sendable () -> Bool
  private let wantsEnclave: Bool
  private var code: PairingBegun?
  private var busy = false
  /// What was stored before the new device answered.
  private var stored = false

  /// `wantsEnclave` is true in a release: an approval key made in software is then refused.
  public init(
    state: StateBox, secrets: Secrets, prompts: any OwnerPrompts, clock: any HostClock,
    wantsEnclave: Bool, isLocked: @escaping @Sendable () -> Bool
  ) {
    self.state = state
    self.secrets = secrets
    self.prompts = prompts
    self.clock = clock
    self.wantsEnclave = wantsEnclave
    self.isLocked = isLocked
  }

  /// Only the window of the app calls this.
  public func open(_ daemon: any DaemonCalling) async throws -> PairingBegun {
    guard !isLocked() else { throw Self.locked }
    let begun: PairingBegun = try await daemon.call(.daemonPairingBegin, Nothing())
    code = begun
    return begun
  }

  public func close(_ daemon: any DaemonCalling) async {
    guard code != nil else { return }
    code = nil
    let _: Done? = try? await daemon.call(.daemonPairingCancel, PairingCancelParams())
  }

  /// `local_auth` with the purpose `pair`. True once both screens were confirmed and the key is active.
  func confirm(_ p: PairPurpose, _ daemon: any DaemonCalling) async throws -> Bool {
    guard !busy else { throw HelperFailure(.conflict, "another device is being paired") }
    guard !isLocked() else { throw Self.locked }
    busy = true
    stored = false
    defer { busy = false }
    let body = try check(p)
    guard let digits = sixDigits(daemonPub: p.daemonPub, signPub: body.signPub) else {
      throw HelperFailure(.badSignature, "the key of the device is not a key")
    }
    let id = body.approvePub.flatMap(keyId(of:))
    do {
      let agreed = try await within(seconds: Self.patience, clock) {
        try await self.agree(p.deviceId, body, id, digits, daemon)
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
    _ deviceId: String, _ body: PairingBody, _ id: String?, _ digits: String,
    _ daemon: any DaemonCalling
  ) async throws -> Bool {
    let question = OwnerQuestion.pair(
      name: shownName(body.name), kind: body.deviceKind.rawValue, digits: digits)
    guard try await prompts.confirm(question) else { return false }
    guard !isLocked() else { throw Self.locked }
    // The code was good for one claim.
    code = nil
    let first: Int? =
      state.now.epoch == nil
      ? try await (daemon.call(.daemonStatus, Nothing()) as DaemonStatus).epoch : nil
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
    let answer: PairingConfirmed = try await daemon.call(
      .daemonPairingConfirm, PairingConfirmParams(deviceId: deviceId, keyId: id))
    try Task.checkCancellation()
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
    guard body.v == 1, body.kind == "pairing",
      verifySignature(p.request.body, p.request.signature, body.signPub)
    else { throw HelperFailure(.badSignature, "the signature does not check") }
    let own = base64url(try secrets.identity().publicKey.x963Representation)
    guard p.daemonPub == own, body.daemonKeyHash == daemonKeyHash(of: own) else {
      throw HelperFailure(.approvalMismatch, "this is not the key of this Mac")
    }
    guard let code, code.code == body.code, code.expiresAt > clock.millis() else {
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
      guard body.approveKeyKind == "enclave" || !wantsEnclave else {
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
