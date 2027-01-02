import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

/// A place in the network at which the host can call this Mac while it shows its code (R-519).
public protocol OfferPlace: Sendable {
  /// What the offer says of it.
  var link: OfferedLink { get }
  /// The way back to the next one who calls. Who that is, nobody knows yet. Nil once this place is closed.
  func next() async -> (any Transport)?
  func close()
}

/// What Xinu Host on this same Mac says to an offer that was handed to it.
public enum HostWord: Sendable, Equatable {
  /// Its window is open. The key and the device id are the daemon's.
  case opened(PairingOpened)
  /// Both have said yes. It is what `GET /pair/status` says to a device that comes over the link.
  case paired(PairStatus)
}

/// One offer in the hands of Xinu Host on this Mac.
public protocol HostTalk: Sendable {
  /// Ends without `paired` when the host said no, and throws `hostSilent` when it went away.
  var words: AsyncThrowingStream<HostWord, any Error> { get }
  /// The owner's word on the six digits.
  func answer(_ answer: SignedPairing)
  /// Whoever leaves takes the question at the host back.
  func close()
}

/// For a device that shows a code and scans none.
public struct OfferWays: Sendable {
  /// `secret` is the link key of this device.
  let place: @Sendable (_ secret: Data) async throws -> any OfferPlace
  /// Whether Xinu Host is on this Mac. Then no approval can be signed here, unless the owner signed that (L35, rule 5).
  let hasHost: @MainActor @Sendable () -> Bool
  /// Hands an offer and its secret to Xinu Host on this Mac, once its signature has been checked. Nil where that is not
  /// built.
  let hand: (@Sendable (PairingOffer, Data) async throws -> any HostTalk)?

  public init(
    place: @escaping @Sendable (_ secret: Data) async throws -> any OfferPlace,
    hasHost: @escaping @MainActor @Sendable () -> Bool,
    hand: (@Sendable (PairingOffer, Data) async throws -> any HostTalk)? = nil
  ) {
    self.place = place
    self.hasHost = hasHost
    self.hand = hand
  }

  /// A device that scans codes itself.
  public static let none = OfferWays(
    place: { _ in throw OfferFailure.notBuilt }, hasHost: { false })
}

public enum OfferFailure: Error, Equatable {
  /// This version of the app has no link by which it could be called.
  case notBuilt
  /// Nobody could call this Mac here.
  case noWay
  /// Whoever called does not know the secret of the code.
  case wrongKey
  case tooOld(LinkState.TooOld)
  /// The clock of this Mac is wrong by more than the host allows.
  case clock
  case refused
  /// The Xinu Host on this Mac is not the one that its signature promises.
  case hostForged
  /// It does not run, or it went away.
  case hostSilent
  /// The owner declined there, its time ran out, or another device can approve already.
  case hostRefused
  /// The two windows showed other digits.
  case differed
  /// Touch ID cannot be reached, and this offer is about nothing else.
  case noSensor
  /// The host has another key than the one that this Mac knew, and did not prove that it came back from its backup.
  case anotherHost
}

/// A Mac that is paired already and shows a code again (L35, rules 6 and 7).
struct PairedBefore {
  let identity: Identity
  /// The owner signed that this Mac may approve although Xinu Host is on it.
  let mayApprove: Bool
  /// Whether the daemon counts this approval key as the one of this Mac. Nil when the daemon no longer knows the Mac or
  /// cannot be reached the way it was: then the Mac comes as a new device.
  let counts: (@MainActor (_ keyId: String) async -> Bool)?
  /// Whether the host at this place, to which the new link key leads, holds the secret of the one before.
  let isSuccessor: @MainActor (LinkPlace, _ daemonPub: String, _ linkSecret: Data) async -> Bool
}

/// Shows an offer that a device which can approve scans, and waits until the host calls. Nobody is asked for an address.
/// The host is believed only when it proves with the secret of the code that the owner's other device sent it here.
/// Until then no key counts, and any other end removes what was made. With Xinu Host on this same Mac the offer may be
/// handed to it instead, and the owner compares six digits (L35, rule 4).
///
/// A Mac that is paired already uses the same way to get a new approval key, or to come back to a host that was restored.
/// Its outbox, its ledger and what it knows of the log stay.
@MainActor @Observable
public final class Offering {
  public enum Step: Equatable {
    case making
    case shown(code: String, until: Date)
    /// Its time is over, and the code is no longer on the screen.
    case over
    /// Xinu Host on this Mac has the offer, and its window is about to open.
    case asking
    /// Its window shows six digits, and so does this one.
    case match(digits: String)
    /// This side said yes; the host has not yet.
    case waiting
    /// The host has proved itself, and what is here is made ready.
    case joining
    case done
    case failed(OfferFailure)
  }

  public private(set) var step: Step = .making
  /// This Mac asks for the right to approve as well.
  public private(set) var willApprove = false
  /// It does not, because Xinu Host runs here.
  public private(set) var hasHost = false
  /// Only the right to approve is new. The Mac stays the device that it is.
  public var isRenewal: Bool { before?.counts != nil }
  public var isFirst: Bool { before == nil }
  /// What becomes of the pairing before. It is known once the host has proved itself.
  private(set) var reason: PairingReason

  /// The app of the owner, or a Mac that only helps. That one never asks for the right to approve (R-683).
  @ObservationIgnored private let kind: PairingOffer.Kind
  @ObservationIgnored private let before: PairedBefore?
  @ObservationIgnored private let vault: any KeyVault
  @ObservationIgnored private let ways: OfferWays
  @ObservationIgnored private let name: String
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  /// Writes down which keys are made next, or refuses.
  @ObservationIgnored private let onKeys: @MainActor (Offering, KeyRef) throws -> Void
  /// Removes keys that came to nothing.
  @ObservationIgnored private let onFailed: @MainActor (KeyRef) -> Void
  /// Makes the new identity the one that counts, or refuses.
  @ObservationIgnored private let onDone: @MainActor (Offering, Identity) async throws -> Void
  @ObservationIgnored private var showing: Task<Void, Never>?
  /// Takes the owner's word on the six digits, once.
  @ObservationIgnored private var compared: ((Bool) -> Void)?
  @ObservationIgnored private var isOver = false

  /// How often the host is asked whether the owner's other device has let this one in.
  private static let pause: Duration = .seconds(1)

  init(
    name: String, kind: PairingOffer.Kind = .mac, before: PairedBefore? = nil,
    vault: any KeyVault, ways: OfferWays,
    clock: any Clock<Duration>, now: @escaping @Sendable () -> Date,
    onKeys: @escaping @MainActor (Offering, KeyRef) throws -> Void,
    onFailed: @escaping @MainActor (KeyRef) -> Void,
    onDone: @escaping @MainActor (Offering, Identity) async throws -> Void
  ) {
    self.name = name
    self.kind = kind
    self.before = before
    reason = before == nil ? .first : .newKeys
    self.vault = vault
    self.ways = ways
    self.clock = clock
    self.now = now
    self.onKeys = onKeys
    self.onFailed = onFailed
    self.onDone = onDone
  }

  /// Makes a new offer with new keys. A code is good for one use, and what a host has refused once stays refused.
  public func show() {
    begin(.making) { try await $0.isRenewal ? $0.renewed($1) : $0.shown($1) }
  }

  /// Xinu Host is on this Mac, and an offer can be handed to it. No right to approve ever comes that way.
  public var canPairHere: Bool { hasHost && ways.hand != nil && !isRenewal }

  /// Makes a new offer that is on no screen, and hands it to Xinu Host on this Mac.
  public func pairHere() {
    guard canPairHere else { return }
    begin(.asking) { try await $0.handed($1) }
  }

  /// "They match" or "They differ".
  public func answer(match: Bool) {
    guard case .match = step, let say = compared else { return }
    compared = nil
    if match { step = .waiting }
    say(match)
  }

  private func begin(
    _ first: Step, _ way: @escaping @MainActor (Offering, Made) async throws -> Found?
  ) {
    guard !isOver, step != .done else { return }
    let before = showing
    before?.cancel()
    step = first
    showing = Task { [weak self] in
      await before?.value
      guard !Task.isCancelled else { return }
      await self?.run(way)
    }
  }

  /// The owner left.
  public func cancel() async {
    abandon()
    await showing?.value
  }

  func abandon() {
    isOver = true
    showing?.cancel()
  }

  /// The keys of one offer.
  private struct Made {
    let signer: any DeviceSigner
    let approvePub: String?
    let linkPub: String
    let linkSecret: Data
  }

  /// What was made for one code.
  private struct Claim: Sendable {
    let offerId: String
    let secret: Data
    let signer: any DeviceSigner
  }

  /// A host that knows the secret of the code.
  private struct Found: Sendable {
    let daemonPub: String
    let deviceId: DeviceId
    let epoch: Int
    let place: LinkPlace
  }

  /// `way` ends with the host that proved itself, or with nil when the time of the code is over.
  private func run(_ way: @MainActor (Offering, Made) async throws -> Found?) async {
    // For which daemon the first ones are, nobody knows before it has called.
    let keys = KeyRef(for: before?.identity.pairing ?? "offer.\(UUID().uuidString)")
    var made = [keys]
    do {
      try onKeys(self, keys)
      hasHost = ways.hasHost()
      let new = try make(keys)
      let found = try await way(self, new)
      try Task.checkCancellation()
      guard let found else {
        step = .over
        return undo(made)
      }
      step = .joining
      var bound = keys
      if before?.identity.daemonPub != found.daemonPub {
        if let before {
          guard await before.isSuccessor(found.place, found.daemonPub, new.linkSecret) else {
            throw OfferFailure.anotherHost
          }
          reason = .afterRestore
        }
        bound = KeyRef(with: found.daemonPub)
        made.append(bound)
        try onKeys(self, bound)
        try vault.give(keys, to: bound)
      }
      try await onDone(self, identity(at: found, bound))
      step = .done
    } catch {
      undo(made)
      if !(error is CancellationError), !isOver { step = .failed(Self.failure(error)) }
    }
  }

  private func make(_ keys: KeyRef) throws -> Made {
    let mayApprove = kind == .mac && (!hasHost || before?.mayApprove == true)
    let signer: any DeviceSigner
    let approvePub: String?
    if let before, before.counts != nil {
      guard mayApprove else { throw OfferFailure.refused }
      // By its device key and its link key the daemon knows that it is the same Mac.
      try vault.give(before.identity.keys, to: keys)
      signer = try vault.signers(keys).device
      approvePub = try vault.makeApprovalKey(keys).publicKey
    } else {
      signer = try vault.makeDeviceKey(keys)
      approvePub =
        mayApprove && vault.biometry != .none ? try vault.makeApprovalKey(keys).publicKey : nil
      _ = try vault.makeLinkKey(keys)
    }
    guard let secret = try vault.linkSecret(keys), let linkPub = LinkKeys.publicKey(of: secret)
    else { throw KeyVaultError.noKeys }
    return Made(signer: signer, approvePub: approvePub, linkPub: linkPub, linkSecret: secret)
  }

  private func identity(at found: Found, _ keys: KeyRef) -> Identity {
    if let before, isRenewal { return before.identity.with(keys: keys) }
    var new = Identity(
      place: .link(found.place), daemonPub: found.daemonPub, deviceId: found.deviceId,
      epoch: found.epoch, keys: keys)
    guard let old = before?.identity else { return new }
    new.keep(of: old)
    if reason == .newKeys {
      new.hostSignPub = old.hostSignPub
    } else {
      new.earlier = EarlierPairing(
        old, linkSecret: try? vault.linkSecret(old.keys), since: now().millis)
    }
    return new
  }

  /// The way over the owner's other device for a new approval key alone. Nobody dials here, since the daemon is on the
  /// line, and the pinned one says itself which key it counts.
  private func renewed(_ made: Made) async throws -> Found? {
    guard let before, let counts = before.counts, case .link(let place) = before.identity.place,
      let keyId = made.approvePub.flatMap(Wire.keyId)
    else { throw OfferFailure.refused }
    let offer = try offer(
      by: made.signer, made.approvePub, OfferedLink(id: made.linkPub, relays: []))
    try show(offer, LinkKeys.newSecret())
    let asking = Task { [clock] in
      while !Task.isCancelled {
        if await counts(keyId) { return true }
        try? await clock.sleep(for: Self.pause)
      }
      return false
    }
    let timer = Task { [clock] in
      guard (try? await clock.sleep(for: .milliseconds(OfferCode.life))) != nil else { return }
      asking.cancel()
    }
    defer { timer.cancel() }
    var isIn = await withTaskCancellationHandler {
      await asking.value
    } onCancel: {
      asking.cancel()
    }
    try Task.checkCancellation()
    // It may have been let in with the last second of the code.
    if !isIn { isIn = await counts(keyId) }
    guard isIn else { return nil }
    let known = before.identity
    return Found(
      daemonPub: known.daemonPub, deviceId: known.deviceId, epoch: known.epoch, place: place)
  }

  private func show(_ offer: PairingOffer, _ secret: Data) throws {
    willApprove = offer.approvePub != nil
    step = .shown(
      code: try OfferCode(offer, secret: secret).text(),
      until: Date(timeIntervalSince1970: Double(offer.expiresAt) / 1000))
  }

  /// The way over the owner's other device: it reads the code, and the host calls here.
  private func shown(_ made: Made) async throws -> Found? {
    let place = try await placed(made.linkSecret)
    defer { place.close() }
    try Task.checkCancellation()
    let secret = LinkKeys.newSecret()
    let offer = try offer(by: made.signer, made.approvePub, place.link)
    try show(offer, secret)
    let claim = Claim(offerId: offer.offerId, secret: secret, signer: made.signer)
    return try await called(at: place, claim)?.get()
  }

  /// The way over the desk of this Mac. Nobody dials here, so the offer names no relay, and it never brings an approval
  /// key.
  private func handed(_ made: Made) async throws -> Found? {
    guard hasHost, let hand = ways.hand else { throw OfferFailure.hostSilent }
    let secret = LinkKeys.newSecret()
    let offer = try offer(by: made.signer, nil, OfferedLink(id: made.linkPub, relays: []))
    let claim = Claim(offerId: offer.offerId, secret: secret, signer: made.signer)
    let talk = try await hand(offer, secret)
    defer {
      compared = nil
      talk.close()
    }
    let (words, say) = AsyncThrowingStream<HostWord, any Error>.makeStream()
    let listening = Task {
      do {
        for try await word in talk.words { say.yield(word) }
        say.finish()
      } catch { say.finish(throwing: error) }
    }
    let timer = Task { [clock] in
      guard (try? await clock.sleep(for: Self.patience)) != nil else { return }
      say.finish(throwing: OfferFailure.hostSilent)
    }
    defer {
      listening.cancel()
      timer.cancel()
    }
    var opened: PairingOpened?
    // The word of the host alone lets nothing in: the owner has to say here too that the digits match.
    var isMatch = false
    for try await word in words {
      switch word {
      case .opened(let new):
        guard opened == nil, let hash = Wire.keyHash(new.daemonPub),
          let digits = Wire.sixDigits(daemonPub: new.daemonPub, signPub: made.signer.publicKey),
          digits == new.sixDigits
        else { throw OfferFailure.wrongKey }
        opened = new
        compared = { match in
          do {
            let answer = PairingAnswer(
              deviceId: new.deviceId, daemonKeyHash: hash, match: match)
            talk.answer(try Self.signed(answer, by: made.signer))
            isMatch = match
            if !match { say.finish(throwing: OfferFailure.differed) }
          } catch { say.finish(throwing: error) }
        }
        step = .match(digits: digits)
      case .paired(let status):
        guard let opened, isMatch, status.deviceId == opened.deviceId else {
          throw OfferFailure.wrongKey
        }
        return try Self.found(status, by: opened.daemonPub, claim).get()
      }
    }
    try Task.checkCancellation()
    throw OfferFailure.hostRefused
  }

  /// The host ends its question with the offer, and then has the daemon's last word to wait for.
  static let patience: Duration = .milliseconds(OfferCode.life) + .seconds(15)

  private static func signed(
    _ answer: PairingAnswer, by signer: any DeviceSigner
  ) throws -> SignedPairing {
    let text = try canonicalJson(answer)
    return SignedPairing(body: text, signature: try signer.sign(Data(text.utf8)))
  }

  private func placed(_ secret: Data) async throws -> any OfferPlace {
    do { return try await ways.place(secret) } catch {
      if error is CancellationError || error is OfferFailure { throw error }
      throw OfferFailure.noWay
    }
  }

  private func undo(_ made: [KeyRef]) {
    willApprove = false
    for keys in made.reversed() { onFailed(keys) }
  }

  private func offer(
    by signer: any DeviceSigner, _ approvePub: String?, _ link: OfferedLink
  ) throws -> PairingOffer {
    let time = now().millis
    var offer = PairingOffer(
      offerId: "off_" + UUID().uuidString.lowercased(), name: String(name.prefix(Self.longestName)),
      kind: kind, signPub: signer.publicKey, approvePub: approvePub, link: link,
      hostInstalled: hasHost, issuedAt: time, expiresAt: time + OfferCode.life, proof: "")
    offer.proof = try signer.sign(Data(offerProofText(offer).utf8))
    return offer
  }

  /// The host takes 255, and a code with fewer letters is easier to read.
  private static let longestName = 64

  /// The first one who proves something, or who is caught at a lie. Nil when the time of the code ends before.
  private func called(
    at place: any OfferPlace, _ claim: Claim
  ) async -> Result<Found, OfferFailure>? {
    let (answers, say) = AsyncStream<Result<Found, OfferFailure>?>.makeStream()
    let (clock, now) = (clock, now)
    let asking = Task {
      await withTaskGroup { group in
        while let way = await place.next() {
          group.addTask {
            let answer = await Self.ask(way, claim, clock, now)
            way.close()
            if let answer { say.yield(answer) }
          }
        }
      }
    }
    let timer = Task {
      guard (try? await clock.sleep(for: .milliseconds(OfferCode.life))) != nil else { return }
      say.yield(nil)
    }
    defer {
      timer.cancel()
      asking.cancel()
    }
    return await withTaskCancellationHandler {
      for await answer in answers { return answer }
      return nil
    } onCancel: {
      say.finish()
    }
  }

  /// Nil when whoever called went away again. That says nothing about the host.
  private static func ask(
    _ way: any Transport, _ claim: Claim, _ clock: any Clock<Duration>,
    _ now: @escaping @Sendable () -> Date
  ) async -> Result<Found, OfferFailure>? {
    do {
      let hello = try await Daemon.hello(way)
      if let side = hello.tooOld { return .failure(.tooOld(side)) }
      let daemon = Daemon(
        transport: way, signer: claim.signer, deviceId: claim.signer.keyId,
        daemonPub: hello.daemonPub, spoken: Spoken(max: hello.protocol.max), now: now)
      while true {
        try Task.checkCancellation()
        do {
          let status: PairStatus = try await daemon.get("/pair/status")
          return found(status, by: hello.daemonPub, claim)
        } catch DaemonError.refused(let body) where body.code == .pairingPending {
        } catch DaemonError.unsigned(let body) where body.code == .pairingPending {}
        try await clock.sleep(for: pause)
      }
    } catch DaemonError.clock { return .failure(.clock) } catch { return nil }
  }

  private static func found(
    _ status: PairStatus, by daemonPub: String, _ claim: Claim
  ) -> Result<Found, OfferFailure> {
    guard status.daemonPub == daemonPub, let place = status.link, LinkKeys.isPublicKey(place.id),
      let hash = Wire.keyHash(daemonPub), let tag = status.hostTag,
      tag == (try? hostTag(claim.secret, hash, claim.offerId))
    else { return .failure(.wrongKey) }
    return .success(
      Found(
        daemonPub: daemonPub, deviceId: status.deviceId, epoch: status.epoch, place: place))
  }

  private static func failure(_ error: any Error) -> OfferFailure {
    if case KeyVaultError.noBiometry = error { return .noSensor }
    return error as? OfferFailure ?? .refused
  }
}
