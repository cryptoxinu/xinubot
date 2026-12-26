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

/// For a device that shows a code and scans none.
public struct OfferWays: Sendable {
  /// `secret` is the link key of this device.
  let place: @Sendable (_ secret: Data) async throws -> any OfferPlace
  /// Whether Xinu Host is on this Mac. Then no approval can be signed here (L35, rule 5).
  let hasHost: @MainActor @Sendable () -> Bool

  public init(
    place: @escaping @Sendable (_ secret: Data) async throws -> any OfferPlace,
    hasHost: @escaping @MainActor @Sendable () -> Bool
  ) {
    self.place = place
    self.hasHost = hasHost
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
}

/// Shows an offer that a device which can approve scans, and waits until the host calls. Nobody is asked for an address.
/// The host is believed only when it proves with the secret of the code that the owner's other device sent it here.
/// Until then no key counts, and any other end removes what was made.
@MainActor @Observable
public final class Offering {
  public enum Step: Equatable {
    case making
    case shown(code: String, until: Date)
    /// Its time is over, and the code is no longer on the screen.
    case over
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
  @ObservationIgnored private var isOver = false

  /// How often the host is asked whether the owner's other device has let this one in.
  private static let pause: Duration = .seconds(1)

  init(
    name: String, vault: any KeyVault, ways: OfferWays, clock: any Clock<Duration>,
    now: @escaping @Sendable () -> Date,
    onKeys: @escaping @MainActor (Offering, KeyRef) throws -> Void,
    onFailed: @escaping @MainActor (KeyRef) -> Void,
    onDone: @escaping @MainActor (Offering, Identity) async throws -> Void
  ) {
    self.name = name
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
    guard !isOver, step != .done else { return }
    let before = showing
    before?.cancel()
    step = .making
    showing = Task { [weak self] in
      await before?.value
      guard !Task.isCancelled else { return }
      await self?.run()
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

  private func run() async {
    // For which daemon they are, nobody knows before it has called.
    let keys = KeyRef(for: "offer.\(UUID().uuidString)")
    var made = [keys]
    do {
      try onKeys(self, keys)
      let signer = try vault.makeDeviceKey(keys)
      hasHost = ways.hasHost()
      let approvePub =
        hasHost || vault.biometry == .none ? nil : try vault.makeApprovalKey(keys).publicKey
      _ = try vault.makeLinkKey(keys)
      guard let linkSecret = try vault.linkSecret(keys) else { throw KeyVaultError.noKeys }
      let place = try await placed(linkSecret)
      defer { place.close() }
      try Task.checkCancellation()
      let secret = LinkKeys.newSecret()
      let offer = try offer(by: signer, approvePub, place.link, hasHost: hasHost)
      willApprove = approvePub != nil
      step = .shown(
        code: try OfferCode(offer, secret: secret).text(),
        until: Date(timeIntervalSince1970: Double(offer.expiresAt) / 1000))
      let claim = Claim(offerId: offer.offerId, secret: secret, signer: signer)
      let answer = await called(at: place, claim)
      try Task.checkCancellation()
      guard let answer else {
        step = .over
        return undo(made)
      }
      let found = try answer.get()
      step = .joining
      let bound = KeyRef(with: found.daemonPub)
      made.append(bound)
      try onKeys(self, bound)
      try vault.give(keys, to: bound)
      try await onDone(
        self,
        Identity(
          place: .link(found.place), daemonPub: found.daemonPub, deviceId: found.deviceId,
          epoch: found.epoch, keys: bound))
      step = .done
    } catch {
      undo(made)
      if !(error is CancellationError), !isOver { step = .failed(Self.failure(error)) }
    }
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
    by signer: any DeviceSigner, _ approvePub: String?, _ link: OfferedLink, hasHost: Bool
  ) throws -> PairingOffer {
    let time = now().millis
    var offer = PairingOffer(
      offerId: "off_" + UUID().uuidString.lowercased(), name: String(name.prefix(Self.longestName)),
      kind: .mac, signPub: signer.publicKey, approvePub: approvePub, link: link,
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
    error as? OfferFailure ?? .refused
  }
}
