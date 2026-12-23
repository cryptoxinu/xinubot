import Foundation
import XinuProtocol
import XinuSigning

public enum OfferAnswer: Sendable, Equatable {
  case confirmed(hostTag: String)
  case refused
}

/// The chat app on this Mac, when no device can approve yet (rule 13). It never brings an approval key.
public actor OfferDesk {
  /// How old an offer may be and how long it may live, in milliseconds.
  static let life = 120_000

  private let state: StateBox
  private let secrets: Secrets
  private let prompts: any OwnerPrompts
  private let clock: any HostClock
  private let isLocked: @Sendable () -> Bool
  private var busy = false
  /// Offers seen, by id, until they would be too old in any case.
  private var seen: [String: Int] = [:]

  public init(
    state: StateBox, secrets: Secrets, prompts: any OwnerPrompts, clock: any HostClock,
    isLocked: @escaping @Sendable () -> Bool
  ) {
    self.state = state
    self.secrets = secrets
    self.prompts = prompts
    self.clock = clock
    self.isLocked = isLocked
  }

  /// The caller has proved that it is the chat app. Every refusal looks the same to it.
  public func take(_ offer: PairingOffer, secret: Data, daemon: any DaemonCalling) async
    -> OfferAnswer
  {
    guard !busy, isGood(offer, secret) else { return .refused }
    busy = true
    defer { busy = false }
    seen[offer.offerId] = offer.expiresAt
    guard
      let opened: PairingOpened = try? await daemon.call(
        .daemonPairingOffer, PairingOfferParams(offer: offer))
    else { return .refused }
    if let tag = await agree(offer, secret, opened, daemon) { return .confirmed(hostTag: tag) }
    return .refused
  }

  private func isGood(_ offer: PairingOffer, _ secret: Data) -> Bool {
    let now = clock.millis()
    seen = seen.filter { $0.value > now }
    guard !isLocked(), offer.approvePub == nil, secret.count == 32, seen[offer.offerId] == nil,
      offer.issuedAt <= now, now - offer.issuedAt <= Self.life, offer.expiresAt > now,
      offer.expiresAt - offer.issuedAt <= Self.life, let proof = try? offerProofText(offer)
    else { return false }
    return verifySignature(proof, offer.proof, offer.signPub)
  }

  private func agree(
    _ offer: PairingOffer, _ secret: Data, _ opened: PairingOpened, _ daemon: any DaemonCalling
  ) async -> String? {
    do {
      let own = base64url(try secrets.identity().publicKey.x963Representation)
      guard opened.daemonPub == own, state.now.devices[opened.deviceId] == nil,
        let digits = sixDigits(daemonPub: own, signPub: offer.signPub), digits == opened.sixDigits
      else { throw HelperFailure(.approvalMismatch, "the daemon named another key") }
      let until = min(offer.expiresAt, opened.expiresAt)
      let question = OwnerQuestion.offer(
        name: shownName(offer.name), digits: digits,
        until: Date(timeIntervalSince1970: Double(until) / 1000))
      let left = Double(until - clock.millis()) / 1000
      let prompts = prompts
      guard try await within(seconds: left, clock, { try await prompts.confirm(question) }),
        !isLocked(), clock.millis() < until
      else { throw HelperFailure(.timeout, "not confirmed") }
      let tag = try hostTag(secret, daemonKeyHash(of: own), offer.offerId)
      let answer: PairingConfirmed = try await daemon.call(
        .daemonPairingConfirm, PairingConfirmParams(deviceId: opened.deviceId, hostTag: tag))
      guard answer.state == .active else { return nil }
      return try state.change { state in
        guard state.devices[opened.deviceId] == nil else { return nil }
        state.devices[opened.deviceId] = .init(
          name: offer.name, kind: "mac", signPub: offer.signPub)
        return tag
      }
    } catch {
      // Without the tag it means that the owner declined, whatever the reason was.
      let id = opened.deviceId
      let told = Task {
        let _: PairingConfirmed? = try? await daemon.call(
          .daemonPairingConfirm, PairingConfirmParams(deviceId: id))
      }
      await told.value
      return nil
    }
  }
}
