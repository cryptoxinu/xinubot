import Foundation
import XinuProtocol
import XinuSigning

public enum OfferAnswer: Sendable, Equatable {
  /// What the daemon says to a new device over the link, with the tag by which the app knows this host.
  case confirmed(PairStatus)
  case refused
}

/// The chat app on this Mac, when no device can approve yet (rule 13). It never brings an approval key.
public actor OfferDesk {
  /// How old an offer may be and how long it may live, in milliseconds.
  static let life = 120_000
  /// How long the daemon has to say what became of an attempt that it was told to end.
  static let lastWord: Double = 10

  private let state: StateBox
  private let secrets: Secrets
  private let prompts: any OwnerPrompts
  private let clock: any HostClock
  private let isLocked: @Sendable () -> Bool
  private let place: @Sendable () throws -> LinkPlace?
  /// The offer that is being asked about, and its device.
  private struct Asking {
    let signPub: String
    let daemon: any DaemonCalling
    let answer: Task<PairStatus?, Never>
    /// The daemon's name for it, once it has one.
    var pairingId: PairingId?
    /// What the daemon ended before it had answered with that name.
    var ended: Set<PairingId> = []
  }
  private var asking: Asking?
  /// Offers seen, by id, until they would be too old in any case.
  private var seen: [String: Int] = [:]

  public init(
    state: StateBox, secrets: Secrets, prompts: any OwnerPrompts, clock: any HostClock,
    isLocked: @escaping @Sendable () -> Bool, place: @escaping @Sendable () throws -> LinkPlace?
  ) {
    self.state = state
    self.secrets = secrets
    self.prompts = prompts
    self.clock = clock
    self.isLocked = isLocked
    self.place = place
  }

  /// The caller has proved that it is the chat app. Every refusal looks the same to it. One window at a time, but a
  /// newer offer of the same app takes the place of its older one, whose window closes. `tell` gives the app what it
  /// needs for the six digits on its own side, once a window opens here.
  public func take(
    _ offer: PairingOffer, secret: Data, daemon: any DaemonCalling,
    tell: @escaping @Sendable (PairingOpened) -> Void = { _ in }
  ) async -> OfferAnswer {
    guard isGood(offer, secret) else { return .refused }
    if let before = asking {
      guard before.signPub == offer.signPub else { return .refused }
      before.answer.cancel()
      _ = await before.answer.value
      // Another one may have come first while this one waited.
      guard !Task.isCancelled, asking == nil, isGood(offer, secret) else { return .refused }
    }
    seen[offer.offerId] = offer.expiresAt
    let answer = Task { await opened(offer, secret, daemon, tell) }
    asking = Asking(signPub: offer.signPub, daemon: daemon, answer: answer)
    // Whoever asked may stop waiting, as when the chat app goes away.
    let status = await withTaskCancellationHandler {
      await answer.value
    } onCancel: {
      answer.cancel()
    }
    return status.map(OfferAnswer.confirmed) ?? .refused
  }

  /// What the owner said in the app. The daemon believes the signature of the offered key and nothing that is said here.
  public func answered(_ answer: SignedPairing) async {
    guard let daemon = asking?.daemon else { return }
    // One that does not count changes nothing: the question ends with its time.
    let _: Done? = try? await daemon.call(
      .daemonPairingAnswer, PairingAnswerParams(answer: answer))
  }

  /// The channel to this daemon has ended, and the question with it.
  func lost(_ daemon: any DaemonCalling) {
    if let asking, asking.daemon as AnyObject === daemon as AnyObject { asking.answer.cancel() }
  }

  /// The daemon has ended this one, so its question closes.
  func cancelled(_ id: PairingId) async {
    guard let asking else { return }
    guard let own = asking.pairingId else {
      self.asking?.ended.insert(id)
      return
    }
    guard own == id else { return }
    asking.answer.cancel()
    _ = await asking.answer.value
  }

  private func opened(
    _ offer: PairingOffer, _ secret: Data, _ daemon: any DaemonCalling,
    _ tell: @Sendable (PairingOpened) -> Void
  ) async -> PairStatus? {
    defer { asking = nil }
    // Without a place on the link the app could never call here.
    guard let link = try? place(),
      let opened: PairingOpened = try? await daemon.call(
        .daemonPairingOffer, PairingOfferParams(offer: offer))
    else { return nil }
    if asking?.ended.contains(opened.pairingId) == true { return nil }
    asking?.pairingId = opened.pairingId
    return await agree(offer, secret, opened, link, daemon, tell)
  }

  private func isGood(_ offer: PairingOffer, _ secret: Data) -> Bool {
    let now = clock.millis()
    seen = seen.filter { $0.value > now }
    guard !isLocked(), offer.kind == .mac, offer.approvePub == nil, secret.count == 32,
      seen[offer.offerId] == nil,
      offer.issuedAt <= now, now - offer.issuedAt <= Self.life, offer.expiresAt > now,
      offer.expiresAt - offer.issuedAt <= Self.life, let proof = try? offerProofText(offer)
    else { return false }
    return verifySignature(proof, offer.proof, offer.signPub)
  }

  private static func fits(_ known: HelperState.Device?, _ offer: PairingOffer) -> Bool {
    guard let known else { return true }
    return !known.revoked && known.kind == "mac" && known.signPub == offer.signPub
  }

  private func agree(
    _ offer: PairingOffer, _ secret: Data, _ opened: PairingOpened, _ link: LinkPlace,
    _ daemon: any DaemonCalling, _ tell: @Sendable (PairingOpened) -> Void
  ) async -> PairStatus? {
    var saidYes = false
    do {
      let own = base64url(try secrets.identity().publicKey.x963Representation)
      // A Mac that is paired keeps its id, and only its own key can offer it again.
      guard opened.daemonPub == own, Self.fits(state.now.devices[opened.deviceId], offer),
        let digits = sixDigits(daemonPub: own, signPub: offer.signPub), digits == opened.sixDigits
      else { throw HelperFailure(.approvalMismatch, "the daemon named another key") }
      let until = min(offer.expiresAt, opened.expiresAt)
      let question = OwnerQuestion.offer(
        name: shownName(offer.name), digits: digits,
        until: Date(timeIntervalSince1970: Double(until) / 1000))
      let left = Double(until - clock.millis()) / 1000
      tell(opened)
      let (prompts, state, isLocked) = (prompts, state, isLocked)
      guard try await within(seconds: left, clock, { try await prompts.confirm(question) }),
        !isLocked(), clock.millis() < until, !Task.isCancelled
      else { throw HelperFailure(.timeout, "not confirmed") }
      let first = try await whileUnlocked(clock, isLocked) { try await firstEpoch(state, daemon) }
      let tag = try hostTag(secret, daemonKeyHash(of: own), offer.offerId)
      saidYes = true
      let answer = try await settled(opened.pairingId, tag, daemon)
      // The daemon has written the device before it says so. Nothing ends it from here on, or only one side had it.
      guard answer.state == .active else { return nil }
      return try state.change { state in
        let known = state.devices[opened.deviceId]
        guard Self.fits(known, offer) else { return nil }
        state.devices[opened.deviceId] = .init(
          name: offer.name, kind: "mac", signPub: offer.signPub, enrolment: known?.enrolment)
        state.epoch = state.epoch ?? first
        return state.epoch.map {
          PairStatus(
            deviceId: opened.deviceId, epoch: $0, daemonPub: own, hostTag: tag, link: link)
        }
      }
    } catch {
      // Without the tag it means that the owner declined, whatever the reason was. After a yes only a cancel ends it.
      guard !saidYes else { return nil }
      let id = opened.pairingId
      let told = Task {
        let _: PairingConfirmed? = try? await daemon.call(
          .daemonPairingConfirm, PairingConfirmParams(pairingId: id))
      }
      await told.value
      return nil
    }
  }

  /// What the daemon says after the owner's yes. When the Mac locks, or nobody waits any more, it is told to end the
  /// attempt; but it may have written the device at that very moment, so its own answer decides and is waited for.
  private func settled(_ id: PairingId, _ tag: String, _ daemon: any DaemonCalling) async throws
    -> PairingConfirmed
  {
    let (clock, isLocked) = (clock, isLocked)
    let asked = Task { () throws -> PairingConfirmed in
      try await daemon.call(
        .daemonPairingConfirm, PairingConfirmParams(pairingId: id, hostTag: tag))
    }
    let watch = Task { while !isLocked() { try await clock.sleep(seconds: 1) } }
    let end = Task {
      _ = await watch.result
      guard !Task.isCancelled else { return }
      let told: Done? = try? await daemon.call(
        .daemonPairingCancel, PairingCancelParams(pairingId: id))
      if told != nil { try? await clock.sleep(seconds: Self.lastWord) }
      asked.cancel()
    }
    let answer = await withTaskCancellationHandler {
      await asked.result
    } onCancel: {
      watch.cancel()
    }
    end.cancel()
    watch.cancel()
    return try answer.get()
  }
}
